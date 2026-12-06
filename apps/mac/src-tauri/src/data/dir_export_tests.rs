//! Admin › Directory › Export end to end on a temporary PostgreSQL 19 cluster and a small synthetic Directory (35
//! merged people, two datasets' source rows, four merged companies): every format, several parts in one file, CSV
//! quoting, SQL loaded back with psql, Excel's numbered sheets and its cap, the .zip, privacy (region-blocked,
//! suppressed and erased people never in the file), the role check, the disk check, the Save panel, a stop while
//! closing, the audit log and Reveal in Finder.

use std::fs;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::dir_export::{set_save_picker, set_test_excel_limits, zip_entry_name, Format, TEST_LIMITS_LOCK};
use super::jobs::TaskHelpers;
use super::pg::s;
use super::tests::{clone_env, setup, status, T};
use super::util::lit;

const DS_A: &str = "00000000-0000-4000-8000-00000000000a";
const DS_B: &str = "00000000-0000-4000-8000-00000000000b";
const TRICKY: &str = "Head, \"R&D\"\nLab\t\\x";

/// Source rows of a dataset: (person id, email, title, country).
fn write_sources(t: &T, ds: &str, rows: &[(i64, String, String, &str)]) {
    let types = climbos_directory::local::merged::source_column_types();
    let sel: Vec<String> = rows
        .iter()
        .enumerate()
        .map(|(n, (pid, email, title, country))| {
            let cols: Vec<String> = types
                .iter()
                .map(|(c, ty)| match c.as_str() {
                    "person_id" => format!("{pid}::bigint as person_id"),
                    "dataset_id" => format!("'{ds}' as dataset_id"),
                    "row" => format!("{n}::bigint as row"),
                    "imported_at" => "now()::timestamp as imported_at".into(),
                    "email" => format!("{} as email", lit(email)),
                    "title" => format!("{} as title", if title.is_empty() { "null".into() } else { lit(title) }),
                    "country" => format!("'{country}' as country"),
                    "email_status" => "'valid' as email_status".into(),
                    "region_blocked" => format!("{} as region_blocked", *country == "DE"),
                    _ => format!("null::{ty} as {c}"),
                })
                .collect();
            format!("select {}", cols.join(", "))
        })
        .collect();
    let dir = t.store.root.join("source").join(format!("ds={ds}"));
    fs::create_dir_all(&dir).unwrap();
    let c = t.store.duck.connect().unwrap();
    c.run(&format!("copy ({}) to '{}' (format parquet)", sel.join(" union all "), dir.join("test.parquet").display())).unwrap();
}

/// Four merged companies: one shown, one whose people are all hidden, one suppressed, one from a company-only dataset.
fn write_companies(t: &T) {
    let cols = climbos_directory::local::companies::company_columns();
    let rows = [("d:acme.com", "Acme", "acme.com", 2, 2), ("d:euonly.de", "EU only", "euonly.de", 2, 0), ("d:spam.example", "Spam", "spam.example", 1, 1), ("d:pdl.io", "PDL Co", "pdl.io", 0, 0)];
    let sel: Vec<String> = rows
        .iter()
        .map(|(key, name, domain, people, visible)| {
            let v: Vec<String> = cols
                .iter()
                .map(|(c, ty)| match *c {
                    "key" => format!("'{key}' as key"),
                    "name" => format!("'{name}' as name"),
                    "domain" => format!("'{domain}' as domain"),
                    "people" => format!("{people}::bigint as people"),
                    "visible_people" => format!("{visible}::bigint as visible_people"),
                    "updated_at" => "now()::timestamp as updated_at".into(),
                    _ => format!("null::{ty} as {c}"),
                })
                .collect();
            format!("select {}", v.join(", "))
        })
        .collect();
    let root = t.store.root.join("companies");
    fs::create_dir_all(root.join("v1")).unwrap();
    let c = t.store.duck.connect().unwrap();
    c.run(&format!("copy ({}) to '{}' (format parquet)", sel.join(" union all "), root.join("v1").join("part-0.parquet").display())).unwrap();
    fs::write(root.join("manifest.json"), json!({ "version": 1, "base": "v1", "delta": [], "delta_seq": 1, "companies": 4, "bytes": 0, "updated_at": "2026-12-06T00:00:00Z" }).to_string()).unwrap();
}

impl T {
    /// Starts an export and runs its job; the finished job's result.
    async fn export(&self, args: Value) -> Map<String, Value> {
        let r = self.rpc("climbos_data_dir_export", args).await;
        let id = r["job_id"].as_str().unwrap_or_else(|| panic!("no job: {r}")).to_string();
        let j = self.run(&id).await;
        assert_eq!(s(&j, "status"), "done", "{:?}", j.get("error"));
        let mut res = j["result"]["result"].as_object().unwrap().clone();
        res.insert("job_id".into(), json!(id));
        res.insert("detail".into(), j["result"]["detail"].clone());
        res
    }
    fn duck_rows(&self, sql: &str) -> Vec<Map<String, Value>> {
        self.store.duck.connect().unwrap().rows(sql, &[]).unwrap()
    }
}

fn out(t: &T, name: &str) -> String {
    let d = t.tmp.path().join("exports out");
    fs::create_dir_all(&d).unwrap();
    d.join(name).display().to_string()
}

fn zip_text(path: &str, entry: &str) -> String {
    let mut z = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    let mut f = z.by_name(entry).unwrap_or_else(|_| panic!("no {entry} in {path}"));
    let mut text = String::new();
    f.read_to_string(&mut text).unwrap();
    text
}

#[test]
fn directory_export_every_format_privacy_limits_and_jobs() {
    let _g = TEST_LIMITS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let Some(t) = setup() else { return };
    // A: a0..a29 (people 1..30; a0..a2 in Germany), a3 with a title that needs quoting and escaping; B: b0..b4.
    let a: Vec<(i64, String, String, &str)> = (0..30).map(|i| (i + 1, format!("a{i}@data.io"), if i == 3 { TRICKY.to_string() } else { "Engineer".to_string() }, if i < 3 { "DE" } else { "US" })).collect();
    write_sources(&t, DS_A, &a);
    write_sources(&t, DS_B, &(0..5).map(|i| (100 + i, format!("b{i}@data.io"), String::new(), "US")).collect::<Vec<_>>());
    write_companies(&t);
    tauri::async_runtime::block_on(async {
        // a4 suppressed, the spam.example domain too, and a5 erased (still waiting to leave the files).
        t.rpc("climbos_data_suppression_add", json!({ "value": "a4@data.io" })).await;
        t.rpc("climbos_data_suppression_add", json!({ "value": "spam.example" })).await;
        let mut patch = Map::new();
        patch.insert("pending_erase".into(), json!(["a5@data.io"]));
        patch.insert("pending_erase_ids".into(), json!([6]));
        t.env.dir.save_manifest(patch).unwrap();

        // Members can't; Admins can. The choices: both datasets with their rows, people and companies.
        assert_eq!(status(&t.call("climbos_data_dir_export_options", json!({}), &t.member).await.unwrap_err()), 403);
        assert_eq!(status(&t.call("climbos_data_dir_export", json!({ "parts": ["people"], "format": "csv", "path": out(&t, "m.csv") }), &t.member).await.unwrap_err()), 403);
        let o = t.call("climbos_data_dir_export_options", json!({}), &t.admin).await.unwrap();
        let ds: Vec<(String, u64)> = o["datasets"].as_array().unwrap().iter().map(|d| (d["name"].as_str().unwrap().to_string(), d["rows"].as_u64().unwrap())).collect();
        assert_eq!(ds, vec![("Dataset A".to_string(), 30), ("Dataset B".to_string(), 5)]);
        assert_eq!(o["companies"]["rows"], 4);
        assert!(o["columns"]["people"].as_array().unwrap().iter().any(|c| c["name"] == "prov" && c["provenance"] == true));
        let e = t.rpc("climbos_data_dir_export_estimate", json!({ "parts": ["people", DS_A], "format": "xlsx" })).await;
        assert_eq!(e["excel"]["ok"], true, "{e}");
        assert!(e["bytes"].as_f64().unwrap() > 0.0 && e["default_name"].as_str().unwrap().ends_with(".xlsx"), "{e}");
        assert_eq!(status(&t.call("climbos_data_dir_export", json!({ "parts": [], "format": "csv", "path": out(&t, "x.csv") }), &t.owner).await.unwrap_err()), 400);
        assert_eq!(status(&t.call("climbos_data_dir_export", json!({ "parts": ["people"], "format": "doc", "path": out(&t, "x.csv") }), &t.owner).await.unwrap_err()), 400);

        // CSV: every part in one file, a dataset column first; nobody hidden in it; RFC 4180 quoting.
        let r = t.export(json!({ "parts": ["people", DS_A, DS_B, "companies"], "format": "csv", "path": out(&t, "all.csv") })).await;
        assert_eq!(r["rows"], 30 + 25 + 5 + 2, "{r:?}");
        let path = r["path"].as_str().unwrap().to_string();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("dataset,"), "{}", &text[..80]);
        assert!(text.contains("\"Head, \"\"R&D\"\"\nLab\t\\x\""), "quoting");
        for hidden in ["a0@data.io", "a2@data.io", "a4@data.io", "a5@data.io", "spam.example", "euonly.de"] {
            assert!(!text.contains(hidden), "{hidden} is in the file");
        }
        let counts = t.duck_rows(&format!("select dataset, count(*)::bigint as n from read_csv('{path}', header = true, all_varchar = true) group by dataset order by dataset"));
        let counts: Vec<(String, i64)> = counts.iter().map(|r| (r["dataset"].as_str().unwrap().to_string(), r["n"].as_i64().unwrap())).collect();
        assert_eq!(counts, vec![("All people (merged)".into(), 30), ("Companies (merged)".into(), 2), ("Dataset A".into(), 25), ("Dataset B".into(), 5)]);
        let back = t.duck_rows(&format!("select title from read_csv('{path}', header = true, all_varchar = true) where email = 'a3@data.io' and dataset = 'Dataset A'"));
        assert_eq!(back[0]["title"], TRICKY);
        assert!(r["detail"].as_str().unwrap().starts_with("Exported 62 rows to all.csv"), "{:?}", r["detail"]);

        // SQL: a table per part, COPY … FROM stdin, loaded back into PostgreSQL with psql exactly.
        let r = t.export(json!({ "parts": [DS_A, "people"], "format": "sql", "path": out(&t, "dump") })).await;
        let path = r["path"].as_str().unwrap().to_string();
        assert!(path.ends_with("dump.sql"), "{path}");
        let sql = fs::read_to_string(&path).unwrap();
        assert!(sql.contains("create table \"dataset_a\" (") && sql.contains("copy \"people\" (") && sql.contains("Head, \"R&D\"\\nLab\\t\\\\x") && sql.contains("\t\\N\t"), "{}", &sql[..400]);
        super::tests::owner_exec(&t.socket, "create database export_check").await;
        let psql = t._c.bin.join("psql");
        if psql.exists() {
            let o = std::process::Command::new(&psql)
                .args(["-X", "-q", "-h", &t.socket.display().to_string(), "-p", "5432", "-U", crate::postgres::OWNER, "-d", "export_check", "-f", &path])
                .output()
                .unwrap();
            assert!(o.status.success(), "psql: {}", String::from_utf8_lossy(&o.stderr));
            let c = crate::postgres::owner_client(&t.socket, "export_check").await.unwrap();
            assert_eq!(c.query_one("select count(*) from dataset_a", &[]).await.unwrap().get::<_, i64>(0), 25);
            assert_eq!(c.query_one("select count(*) from people", &[]).await.unwrap().get::<_, i64>(0), 30);
            assert_eq!(c.query_one("select title from dataset_a where email = 'a3@data.io'", &[]).await.unwrap().get::<_, String>(0), TRICKY);
            assert_eq!(c.query_one("select count(*) from dataset_a where seniority is null", &[]).await.unwrap().get::<_, i64>(0), 25);
        }

        // Excel: a sheet per part, numbered sheets past the sheet size, and the cap said up front.
        set_test_excel_limits(11, 50);
        let r = t.export(json!({ "parts": ["people", DS_B], "format": "xlsx", "path": out(&t, "book.xlsx") })).await;
        let path = r["path"].as_str().unwrap().to_string();
        let wb = zip_text(&path, "xl/workbook.xml");
        for name in ["All people (merged)", "All people (merged) (2)", "All people (merged) (3)", "Dataset B"] {
            assert!(wb.contains(&format!("name=\"{name}\"")), "{name}: {wb}");
        }
        assert_eq!(zip_text(&path, "xl/worksheets/sheet1.xml").matches("<row ").count(), 11);
        assert_eq!(zip_text(&path, "xl/worksheets/sheet4.xml").matches("<row ").count(), 6);
        assert!(zip_text(&path, "xl/worksheets/sheet4.xml").contains("b3@data.io"));
        let refused = t.call("climbos_data_dir_export", json!({ "parts": ["people", DS_A], "format": "xlsx", "path": out(&t, "big.xlsx") }), &t.owner).await.unwrap_err();
        assert!(refused.message().starts_with("Excel export holds up to 50 rows (sheets of 10 each)"), "{}", refused.message());
        set_test_excel_limits(0, 0);

        // Parquet with a dataset column; JSON Lines of one dataset without one; a zipped CSV.
        let r = t.export(json!({ "parts": ["people", DS_A], "format": "parquet", "path": out(&t, "p.parquet"), "provenance": true })).await;
        let path = r["path"].as_str().unwrap().to_string();
        let n = t.duck_rows(&format!("select count(*)::bigint as n, count(dataset)::bigint as d, count(prov)::bigint as p from read_parquet('{path}')"));
        assert_eq!((n[0]["n"].as_i64(), n[0]["d"].as_i64()), (Some(55), Some(55)));
        let r = t.export(json!({ "parts": [DS_B], "format": "jsonl", "path": out(&t, "b.jsonl"), "columns": { "dataset": ["email", "person_id"] } })).await;
        let text = fs::read_to_string(r["path"].as_str().unwrap()).unwrap();
        assert_eq!(text.lines().count(), 5);
        assert!(text.starts_with("{\"person_id\":100,\"email\":\"b0@data.io\"}\n") || text.lines().all(|l| l.starts_with("{\"person_id\":")), "{text}");
        let r = t.export(json!({ "parts": [DS_B], "format": "csv", "zip": true, "path": out(&t, "b") })).await;
        let path = r["path"].as_str().unwrap().to_string();
        assert!(path.ends_with("/b.zip"), "{path}");
        assert_eq!(zip_entry_name(Path::new(&path), Format::Csv), "b.csv");
        assert_eq!(zip_text(&path, "b.csv").lines().count(), 6);
        // No half-written files left beside them.
        let left: Vec<String> = fs::read_dir(t.tmp.path().join("exports out")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with('.')).collect();
        assert!(left.is_empty(), "{left:?}");

        // The Save panel: the chosen path, or nothing when cancelled.
        let picked = out(&t, "picked.csv");
        let p2 = picked.clone();
        set_save_picker(Some(Arc::new(move |name: &str, ext: &str| {
            assert!(name.starts_with("climbOS Dataset B ") && ext == "csv", "{name} {ext}");
            Ok(Some(p2.clone()))
        })));
        let r = t.rpc("climbos_data_dir_export", json!({ "parts": [DS_B], "format": "csv" })).await;
        assert_eq!(r["path"], picked);
        assert_eq!(s(&t.run(r["job_id"].as_str().unwrap()).await, "status"), "done");
        set_save_picker(Some(Arc::new(|_: &str, _: &str| Ok(None))));
        assert_eq!(t.rpc("climbos_data_dir_export", json!({ "parts": [DS_B], "format": "csv" })).await, json!({ "cancelled": true }));
        set_save_picker(None);

        // Not enough room on the disk: refused before anything starts.
        let mut small = clone_env(&t.env);
        small.free = Arc::new(|_| 1e9);
        let small = Arc::new(small);
        let e = super::rpc::call(&small, "climbos_data_dir_export", json!({ "parts": ["people"], "format": "csv", "path": out(&t, "full.csv") }), &super::rpc::Caller { role: "authenticated".into(), claims: json!({ "sub": t.owner }) })
            .await
            .unwrap_err();
        assert_eq!(status(&e), 400);
        assert!(e.message().starts_with("There isn't enough free space on that disk"), "{}", e.message());

        // Closing climbOS mid-way: back in the queue, no file; stopped by staff: nothing written.
        let q = t.rpc("climbos_data_dir_export", json!({ "parts": ["people", DS_A], "format": "csv", "path": out(&t, "paused.csv") })).await;
        let id = q["job_id"].as_str().unwrap().to_string();
        let r = t.tasks[super::dir_export::KIND](json!({ "directory_job_id": id }), TaskHelpers { abort: Arc::new(AtomicBool::new(true)), ..Default::default() }).await;
        assert!(r.is_err());
        let j = t.job(&id).await;
        assert_eq!((s(&j, "status"), j["progress"]["stage"].clone()), ("queued".to_string(), json!("Paused")));
        assert!(!Path::new(&out(&t, "paused.csv")).exists());
        t.rpc("climbos_data_stop_job", json!({ "job_id": id })).await;
        assert_eq!(s(&t.run(&id).await, "status"), "failed");
        assert!(!Path::new(&out(&t, "paused.csv")).exists());

        // The audit log, the recent list and Reveal in Finder.
        let audit = t.rpc("climbos_data_audit", json!({ "q": "directory_export" })).await;
        let done: Vec<&Value> = audit.as_array().unwrap().iter().filter(|a| a["action"] == "admin.directory_exported").collect();
        assert!(done.len() >= 6, "{audit}");
        assert!(!done[0].to_string().contains("@data.io"), "people's data in the audit log: {}", done[0]);
        let o = t.rpc("climbos_data_dir_export_options", json!({})).await;
        let recent = o["recent"].as_array().unwrap();
        assert!(recent.len() >= 6 && recent[0]["exists"] == true, "{recent:?}");
        assert_eq!(t.rpc("climbos_data_dir_export_reveal", json!({ "job_id": recent[0]["job_id"] })).await, json!({ "ok": true }));
    });
}
