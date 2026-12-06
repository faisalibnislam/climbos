//! The Directory people search's timing on a synthetic Directory, at this Mac's limits and a slower Mac's:
//!   ROWS=8000000 [BENCH_DIR=<scratch folder>] [REPS=3] [ONLY=normal|slow] [PLAIN=1] [BEFORE=0]
//!   cargo test --release --lib directory::search_bench::bench_search -- --ignored --nocapture
//! It imports a generated CSV through the real import job (people, search table, 1% sample, keyword index), then runs
//! a fixed set of searches the way the search screen does and prints the time to the first page and to the counts.
//! Like the owner's Directory (docs/directory-speed-2026-12.md), it then adds search deltas (5% of rows in 17 files),
//! people deltas (0.5% in 9 files) and AI clean-up flags (0.66% of ids); PLAIN=1 leaves them out. BEFORE=0 skips the
//! pre-speed-work search (search_legacy.rs) each round.
//! Never touches the app's data folder: everything lives in a temporary cluster and scratch folders.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};

use climbos_directory::boost::Machine;

use super::check::guess_directory_mapping;
use super::import::{file_payload, make_import, queue_import, ImportDeps, QueueImport};
use super::jobs::then_recycle;
use climbos_directory::local::sources::preview_source;
use super::rpc_testkit::{env_with, Env, OWNER};
use super::search::set_search_machine;
use super::types::JobCtx;
use crate::db::Role;

const GB: u64 = 1024 * 1024 * 1024;

/// bench.ts writeCsv() (as import_tests.rs writes it), with seniority-bearing titles and some technologies.
fn write_csv(file: &Path, n: u64) {
    use std::io::Write;
    const FIRST: [&str; 20] = ["James", "Mary", "John", "Patricia", "Robert", "Jennifer", "Michael", "Linda", "William", "Elizabeth", "David", "Barbara", "Richard", "Susan", "Joseph", "Jessica", "Thomas", "Sarah", "Ana María", "Seán"];
    const LAST: [&str; 20] = ["Smith", "Johnson", "Williams", "Brown", "Jones", "Garcia", "Miller", "Davis", "Rodriguez", "Martinez", "O'Neill", "Lee", "Walker", "Hall", "Allen", "Young", "King", "Wright", "Scott", "Green"];
    const INDUSTRIES: [&str; 7] = ["Software", "Retail", "Finance", "Healthcare", "Construction", "Education", "Manufacturing"];
    const TITLES: [&str; 16] = [
        "CEO", "Founder", "VP Sales", "Head of Marketing", "Software Engineer", "Account Executive", "Operations Manager", "CFO", "Director of Growth", "Office Manager",
        "Sales Manager", "Marketing Director", "Senior Software Engineer", "HR Manager", "Product Manager", "Customer Success Manager",
    ];
    const PLACES: [[&str; 3]; 14] = [
        ["Austin", "TX", "US"], ["Denver", "CO", "US"], ["New York", "NY", "United States"], ["Toronto", "ON", "Canada"], ["Sydney", "NSW", "Australia"], ["Chicago", "IL", "USA"],
        ["Seattle", "WA", "US"], ["Vancouver", "BC", "CA"], ["Melbourne", "VIC", "AU"], ["London", "", "United Kingdom"], ["Berlin", "", "Germany"], ["Mumbai", "MH", "India"],
        ["Singapore", "", "Singapore"], ["Auckland", "", "New Zealand"],
    ];
    const TECH: [&str; 6] = ["react, aws", "shopify", "salesforce, hubspot", "", "wordpress", "stripe, react"];
    let az = |s: &str| s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect::<String>();
    let mut out = std::io::BufWriter::with_capacity(4 << 20, std::fs::File::create(file).unwrap());
    out.write_all(b"First Name,Last Name,Email,Company,Website,Title,Phone,LinkedIn,City,State,Country,Industry,Employees,Revenue,Technologies\n").unwrap();
    for i in 0..n {
        let p = if i % 20 == 19 { i / 3 } else { i };
        let (f, l) = (FIRST[(p % 20) as usize], LAST[((p >> 3) % 20) as usize]);
        let co = p % 400_000;
        let [city, state, country] = PLACES[(p % 14) as usize];
        let email = if i % 50 == 49 { "n/a".to_string() } else { format!("{}.{}{p}@company{co}.com", az(f), az(l)) };
        let li = if p % 3 == 0 { format!("https://www.linkedin.com/in/{}-{p}", az(f)) } else { String::new() };
        let phone = if p % 4 == 0 { format!("(512) 555-{:04}", p % 10000) } else { String::new() };
        writeln!(
            out,
            "{f},{l},{email},Company {co} Inc,https://www.company{co}.com,{},{phone},{li},{city},{state},{country},{},{},{},\"{}\"",
            TITLES[((p / 7) % 16) as usize],
            INDUSTRIES[(co % 7) as usize],
            [8, 40, 150, 400, 900, 3000, 8000, 20000][(co % 8) as usize],
            ["500000", "4M", "25M", "80M", "300M", "2B"][(co % 6) as usize],
            TECH[(co % 6) as usize],
        )
        .unwrap();
    }
    out.flush().unwrap();
}

/// Imports the CSV into the bench's Directory through the real import job.
fn import(e: &Env, csv: &Path) {
    e.db.pg
        .exec_schema(&format!("insert into public.platform_admins (user_id, role, added_by) values ('{OWNER}', 'owner', '{OWNER}') on conflict do nothing"))
        .unwrap();
    let pv = preview_source(csv, None, Some(&e.dir.duck)).unwrap();
    let headers: Vec<String> = pv["headers"].as_array().unwrap().iter().map(|h| h.as_str().unwrap_or_default().to_string()).collect();
    let q = QueueImport {
        me: OWNER.into(),
        name: "Bench".into(),
        what: csv.file_name().unwrap().to_string_lossy().into_owned(),
        bytes: pv["bytes"].as_f64().unwrap_or(0.0),
        mapping: guess_directory_mapping(&headers),
        headers,
        keep_blocked: true,
        payload: file_payload(&csv.to_string_lossy(), &pv),
        from_db: false,
        format: pv["kind"].as_str().unwrap_or_default().into(),
        ..Default::default()
    };
    let (_, job) = e.db.pg.as_role(Role::ServiceRole, &json!({ "sub": OWNER }), |tx| queue_import(tx, &q)).unwrap();
    let deps = ImportDeps::new(e.db.pg.clone(), e.dir.store.clone(), e.dir.model.clone(), &e.scratch.0.join("storage"), e.dir.log.clone());
    let task = then_recycle(make_import(deps), "directory_import", e.dir.duck.clone());
    let ctx = JobCtx { attempts: 1, max_attempts: 3, queue_name: None, abort: Arc::new(AtomicBool::new(false)) };
    task(&json!({ "directory_job_id": job }), &ctx).unwrap();
}

/// Deltas and flags like the owner's Directory: search deltas for 5% of rows in 17 files, people deltas for 0.5% in 9
/// files, and a flags file with 0.66% of ids put in as the AI clean-up's overlay.
fn add_deltas_and_flags(e: &Env) {
    let t = Instant::now();
    let model = &e.dir.model;
    let store = &e.dir.store;
    let c = model.connect().unwrap();
    store.with_lock(|| {
        for g in 0..9 {
            c.run(&format!("create or replace temp table bench_p as select *, false as deleted from {} where id % 200 = 0 and (id // 200) % 9 = {g}", store.people_sql())).unwrap();
            store.write_delta(&c, "bench_p").unwrap();
        }
    });
    for g in 0..17 {
        c.run(&format!("create or replace temp table bench_ids as select id from {} where id % 20 = 0 and (id // 20) % 17 = {g}", store.people_sql())).unwrap();
        model.search.refresh(&c, "bench_ids", &store.visible_sql(), Some(&model.companies.sql())).unwrap();
    }
    let flags = e.root().join("bench-flags.parquet");
    c.run(&format!("copy (select id from {} where id % 151 = 7) to {} (format parquet)", store.people_sql(), climbos_directory::local::sql::lit_path(&flags))).unwrap();
    drop(c);
    // The bench's own flags for the rest of the run (the process ends with it; the AI clean-up's hook isn't put back).
    let f = format!("(select * from read_parquet({}))", climbos_directory::local::sql::lit_path(&flags));
    super::search::set_overlay(Some(Arc::new(move |_m: &super::merged::DirectoryModel| super::search::SearchOverlay { flags: Some(f.clone()), ..Default::default() })));
    eprintln!(
        "deltas and flags added in {:.1} s: {} search delta files, {} people delta files",
        t.elapsed().as_secs_f64(),
        model.search.manifest().delta.len(),
        store.manifest().delta.len()
    );
}

/// The fixed searches: (name, request body without ws).
fn searches() -> Vec<(&'static str, Value)> {
    vec![
        ("no filter", json!({})),
        // One company's 20 people (company numbers are words of the company name): a narrow keyword search.
        ("narrow keyword (20 people)", json!({ "keywords": "399999" })),
        ("one country", json!({ "person": { "countries": ["US"] } })),
        ("title words", json!({ "keywords": "operations manager" })),
        ("seniority + department", json!({ "person": { "seniority": ["manager", "director", "head"], "department": ["sales", "marketing"] } })),
        ("company size + industry", json!({ "company": { "employees": { "min": 51, "max": 1000 }, "industries": { "include": ["software"] } } })),
        ("can reach", json!({ "person": { "hasEmail": true, "hasPhone": true, "hasLinkedin": true } })),
        ("deep page (10th, by name)", json!({ "sort": { "field": "name", "dir": "asc" }, "person": { "countries": ["US", "CA"] }, "deep": 10 })),
    ]
}

/// The facet groups the search screen opens by default (Job titles and Seniority) plus those of the filters used.
pub fn facets_for(body: &Value) -> Vec<&'static str> {
    let mut f = vec!["seniority"];
    let p = &body["person"];
    let c = &body["company"];
    if p.get("department").is_some() {
        f.push("department");
    }
    if p.get("countries").is_some() {
        f.extend(["country", "state"]);
    }
    if c.get("industries").is_some() {
        f.push("industry");
    }
    if c.get("employees").is_some() {
        f.push("employees_band");
    }
    if p.get("hasEmail").is_some() {
        f.extend(["email_class", "email_status"]);
    }
    f
}

pub const ALL_FACETS: [&str; 11] = ["seniority", "department", "industry", "country", "state", "employees_band", "revenue_band", "email_status", "email_class", "technologies", "time_in_role"];

/// One search the way the screen runs it: (ms to the first page, ms to the counts). The page comes alone, then the
/// counts of the open sections (the screen asks for them once the page is in). Deep pages walk the cursor first and
/// time only the last page (Load more asks no counts).
fn run_one(e: &Env, body: &Value, facets: &[&str]) -> (f64, f64) {
    let mut b = body.clone();
    let deep = b.as_object_mut().and_then(|o| o.remove("deep")).and_then(|d| d.as_u64()).unwrap_or(1);
    b["ws"] = json!(e.ws);
    b["limit"] = json!(25);
    b["session"] = json!("bench");
    let mut page = b.clone();
    page["parts"] = json!("page");
    page["facets"] = json!([]);
    if deep > 1 {
        let mut cursor = Value::Null;
        for _ in 1..deep {
            let mut x = page.clone();
            x["cursor"] = cursor;
            cursor = e.ok("climbos_directory_search", x)["nextCursor"].clone();
        }
        page["cursor"] = cursor;
    }
    let t0 = Instant::now();
    let r = e.ok("climbos_directory_search", page);
    let first = t0.elapsed().as_secs_f64() * 1000.0;
    assert!(r["people"].as_array().is_some_and(|p| !p.is_empty()), "{r}");
    if deep > 1 {
        return (first, first);
    }
    let mut counts = b;
    counts["parts"] = json!("counts");
    counts["facets"] = json!(facets);
    let c = e.ok("climbos_directory_search", counts);
    assert!(c["total"].as_f64().is_some_and(|n| n > 0.0), "{c}");
    (first, t0.elapsed().as_secs_f64() * 1000.0)
}

/// The same search as the screen ran it before the speed work: one call with the page, the total and every filter
/// group's counts (the old screen asked for all of them), nothing shown until all of it was in. Deep pages walk the
/// cursor without counts, as Load more did.
fn run_before(e: &Env, body: &Value) -> f64 {
    let who = super::rpc_testkit::caller(OWNER);
    let mut b = body.clone();
    let deep = b.as_object_mut().and_then(|o| o.remove("deep")).and_then(|d| d.as_u64()).unwrap_or(1);
    b["ws"] = json!(e.ws);
    b["limit"] = json!(25);
    b["facets"] = json!(if deep > 1 { vec![] } else { ALL_FACETS.to_vec() });
    let mut cursor = Value::Null;
    for _ in 1..deep {
        let mut x = b.clone();
        x["cursor"] = cursor;
        cursor = super::search_legacy::search(&e.dir, &x, &who).unwrap()["nextCursor"].clone();
    }
    b["cursor"] = cursor;
    let t0 = Instant::now();
    let r = super::search_legacy::search(&e.dir, &b, &who).unwrap();
    let ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert!(r["people"].as_array().is_some_and(|p| !p.is_empty()), "{r}");
    ms
}

/// CPU seconds this process has used (user + system): steady under load, unlike wall times.
fn cpu() -> f64 {
    // SAFETY: getrusage fills `u` for this process.
    let u = unsafe {
        let mut u: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut u);
        u
    };
    let t = |v: libc::timeval| v.tv_sec as f64 + v.tv_usec as f64 / 1e6;
    t(u.ru_utime) + t(u.ru_stime)
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    v[v.len() / 2]
}

#[test]
#[ignore]
fn bench_search() {
    let rows: u64 = std::env::var("ROWS").ok().and_then(|r| r.parse().ok()).unwrap_or(8_000_000);
    let reps: usize = std::env::var("REPS").ok().and_then(|r| r.parse().ok()).unwrap_or(3);
    let only = std::env::var("ONLY").ok();
    let dir = PathBuf::from(std::env::var("BENCH_DIR").unwrap_or_else(|_| std::env::temp_dir().join("climbos-search-bench").to_string_lossy().into_owned()));
    std::fs::create_dir_all(&dir).unwrap();
    let csv = dir.join(format!("search-people-{rows}.csv"));
    if !csv.exists() {
        let t = Instant::now();
        write_csv(&csv, rows);
        eprintln!("wrote {}: {:.2} GB in {:.1} s", csv.display(), std::fs::metadata(&csv).unwrap().len() as f64 / 1e9, t.elapsed().as_secs_f64());
    }
    // This Mac's own limits (no test caps): the Directory opens with the app's defaults.
    let Some((e, _g)) = env_with("search-bench", |o| {
        // The import's heavy steps get the cap a boosted big Mac gives them (the default 6 GB is too small for
        // several million rows); searches still run under the everyday cap of the Mac being imitated.
        o.memory_limit = Some(std::env::var("MEMORY").unwrap_or_else(|_| "16GB".into()));
        o.threads = None;
    }) else {
        eprintln!("no Postgres build: skipped");
        return;
    };
    let t = Instant::now();
    import(&e, &csv);
    let sm = e.dir.model.search.manifest();
    eprintln!(
        "imported in {:.1} s: {} people in the search table, sample {} rows, {:.2} GB on disk",
        t.elapsed().as_secs_f64(),
        sm.rows,
        sm.sample_rows,
        e.dir.store.manifest().bytes as f64 / 1e9
    );
    if std::env::var("PLAIN").ok().as_deref() != Some("1") {
        add_deltas_and_flags(&e);
    }
    let with_before = std::env::var("BEFORE").ok().as_deref() != Some("0");
    let this = Machine::this();
    let settings: Vec<(&str, Option<Machine>, Option<u64>)> = vec![
        ("normal", None, None),
        // A slower Mac: 4 DuckDB threads, sized as a 4-core, 8 GB machine (searches get its everyday memory cap).
        ("slow", Some(Machine { cores: 4, memory: 8 * GB }), Some(4)),
    ];
    let mut table = vec![];
    for (name, machine, threads) in settings {
        if only.as_deref().is_some_and(|o| o != name) {
            continue;
        }
        set_search_machine(machine);
        let _cap = threads.map(|n| e.dir.duck.limit_threads(n));
        eprintln!(
            "-- {name}: machine {} cores / {} GB, DuckDB {} threads, search cap {}",
            machine.unwrap_or(this).cores,
            machine.unwrap_or(this).memory / GB,
            e.dir.duck.threads_now(),
            e.dir.duck.everyday_limit()
        );
        // Warm the files once so every setting starts from the same cache.
        run_one(&e, &json!({}), &[]);
        let probe = e.ok("climbos_directory_search", json!({ "ws": e.ws, "parts": "counts", "facets": [] }));
        eprintln!("   no-filter total {} (from the sample: {})", probe["total"], probe["totalSampled"]);
        for (label, body) in searches() {
            let deep = body.get("deep").is_some();
            let (mut before, mut first, mut open, mut all, mut cpu_s) = (vec![], vec![], vec![], vec![], vec![]);
            for _ in 0..reps {
                before.push(if with_before { run_before(&e, &body) } else { f64::NAN });
                super::search::clear_search_cache();
                let c0 = cpu();
                let (a, b) = run_one(&e, &body, &facets_for(&body));
                cpu_s.push(cpu() - c0);
                first.push(a);
                open.push(b);
                if !deep {
                    super::search::clear_search_cache();
                    all.push(run_one(&e, &body, &ALL_FACETS).1);
                }
            }
            let row = (name, label, median(before), median(first), median(open), if deep { f64::NAN } else { median(all) }, median(cpu_s));
            eprintln!(
                "{name:6} | {label:26} | before {:8.0} ms | after: first page {:7.0} ms, counts (open groups) {:7.0} ms, counts (all groups) {:7.0} ms | page + open counts {:.1} CPU s",
                row.2, row.3, row.4, row.5, row.6
            );
            table.push(row);
        }
    }
    set_search_machine(None);
    eprintln!("\nsetting | search | before: everything ms | after: first page ms | after: counts, open groups ms | after: counts, all groups ms | page + open counts CPU s");
    for (n, l, b, a, o, x, c) in table {
        eprintln!("{n} | {l} | {b:.0} | {a:.0} | {o:.0} | {x:.0} | {c:.1}");
    }
}
