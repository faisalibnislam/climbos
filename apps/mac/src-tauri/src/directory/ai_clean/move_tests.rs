//! ai-clean-move.test.ts in Rust: the one-time move of the AI clean-up's machine results out of Postgres into the
//! Parquet value cache: in batches, resumable, nothing sent to teammates as deletes (team sync's capture off on the
//! owner's connection), people's decisions left where they are, the sync log's copies cleared with each origin's newest
//! entry kept, and the apply step reading the cache afterwards.
//!
//! (The TypeScript test also pulled into a second Mac's database; here the log itself is checked: no delete is
//! captured, so there is nothing for a teammate to pull.)

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use climbos_directory::aiclean::Field;
use climbos_directory::local::sql::lit;

use super::job::run;
use super::moves::{fresh_move, machine_rows_left, move_to_cache, queue_ai_clean_move, MoveDeps, MoveProgress};
use super::{layer_of, AiCleanDeps};
use crate::directory::pg::Row;
use crate::directory::rpc_testkit::{env, Env, OWNER};
use crate::directory::types::JobCtx;
use crate::sync::store::{apply_changes, install, my_vector, Change};

const N: i64 = 12_000;
const TABLE: &str = "public.directory_clean_values";

fn count(e: &Env, sql: &str) -> i64 {
    e.pg_one(sql, &[])["n"].as_i64().unwrap()
}

/// A count on the owner's connection (team sync's tables belong to the owner).
fn owner_count(c: &tokio_postgres::Client, sql: &str) -> i64 {
    tauri::async_runtime::block_on(crate::sync::store::query_one(c, sql, &[])).unwrap().map(|r| crate::sync::store::int(&r, "n")).unwrap_or(0)
}

fn machine_in_pg(e: &Env) -> i64 {
    count(e, &format!("select count(*)::int as n from {TABLE} where status in ('auto', 'review', 'none')"))
}

fn cached(e: &Env, filter: &str) -> Vec<Row> {
    let layer = layer_of(&e.dir.model);
    e.dir.model.connect().unwrap().rows(&format!("select * from {} where {filter}", layer.cache.sql()), &[]).unwrap()
}

fn run_job(e: &Env, id: &str, abort: bool) -> Result<(), String> {
    let c = JobCtx { attempts: 1, max_attempts: 3, abort: Arc::new(AtomicBool::new(abort)), ..Default::default() };
    run(&e.dir, &json!({ "directory_job_id": id }), &c, &AiCleanDeps { progress_every_ms: 10, ..Default::default() })
}

fn status(e: &Env, id: &str) -> String {
    e.pg_one("select status from public.directory_jobs where id = $1", &[json!(id)])["status"].as_str().unwrap().to_string()
}

#[test]
fn moving_the_clean_ups_values_out_of_postgres() {
    let Some((e, _g)) = env("aiclean-move") else { return };
    // Team sync on this Mac, as climbOS installs it at start (as the owner).
    let owner = e.db.cluster.owner_target();
    let client = tauri::async_runtime::block_on(async {
        let (c, conn) = owner.config("aiclean-move-test").connect(tokio_postgres::NoTls).await.unwrap();
        tauri::async_runtime::spawn(conn);
        install(&c, "mac-a").await.unwrap();
        c
    });
    let vector = || tauri::async_runtime::block_on(my_vector(&client)).unwrap();
    // What 1.2.06 left: every value the pass worked on as a synced row (each write also a sync change and version).
    e.pg(
        &format!(
            "insert into {TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen, run_id, batch)
     select f, 'v' || lpad(i::text, 6, '0'), 'Value ' || i,
            case f when 'title' then '{{\"seniority\":\"head\",\"department\":\"sales\"}}'::jsonb when 'industry' then '{{\"industry\":\"software\"}}'::jsonb
                   when 'place' then '{{\"city\":\"Austin\",\"state\":\"TX\",\"country\":\"US\"}}'::jsonb else '{{\"name\":\"Acme\"}}'::jsonb end,
            'rule', 0.9, 'rules@1', 'r1|e5:-|gl:-|qw:-', 3, (array['auto', 'auto', 'auto', 'review', 'none'])[1 + i % 5], 1 + i % 7, '00000000-0000-4000-8000-0000000000aa', 1
       from generate_series(1, {N}) i, lateral (select (array['title', 'industry', 'place', 'company'])[1 + i % 4] as f) x"
        ),
        &[],
    );
    // People's decisions: these stay.
    e.pg(
        &format!(
            "insert into {TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen, decided_by, decided_at)
     values ('title', 'd1', 'Jefa de ventas', '{{\"seniority\":\"head\",\"department\":\"sales\"}}', 'e5', 0.95, 'e5', 'r1', 3, 'accepted', 4, $1, now()),
            ('title', 'd2', 'Barista', '{{\"seniority\":\"staff\",\"department\":\"sales\"}}', 'e5', 0.94, 'e5', 'r1', 3, 'rejected', 2, $1, now()),
            ('place', 'd3', 'Springfield', '{{\"city\":\"Springfield\",\"state\":\"IL\",\"country\":\"US\"}}', 'rule', 0.9, 'rules@1', 'r1', 3, 'undone', 1, $1, now())"
        ),
        &[json!(OWNER)],
    );

    // Starts with every value in Postgres and in the sync log.
    let vector_before = vector();
    assert_eq!(machine_in_pg(&e), N);
    assert_eq!(owner_count(&client, &format!("select count(*)::int as n from climbos_sync.changes where tbl = '{TABLE}'")), N + 3);
    assert!(machine_rows_left(&e.db.pg).unwrap());

    // Moves in batches and carries on from where it stopped.
    let layer = layer_of(&e.dir.model);
    let saved = Arc::new(Mutex::new(fresh_move()));
    let flushes = AtomicUsize::new(0);
    let connect = || e.dir.model.connect();
    let save = |m: &MoveProgress| {
        *saved.lock().unwrap() = m.clone();
        flushes.fetch_add(1, Ordering::SeqCst);
    };
    let on_stage = |_: &str, _: f64| {};
    let stop_after_one = || flushes.load(Ordering::SeqCst) >= 1;
    let mut p = fresh_move();
    {
        let mut d = MoveDeps::new(&e.db.pg, &layer.cache, &connect, &save, &on_stage, &stop_after_one);
        d.page_rows = 500;
        d.flush_rows = 2_000;
        d.log_rows = 1_000;
        // Stopped after the first file of 2,000 values.
        assert!(!move_to_cache(&d, &mut p).unwrap());
    }
    let moved_first = N - machine_in_pg(&e);
    assert!((2_000..N).contains(&moved_first), "{moved_first}");
    assert!(cached(&e, "true").len() as i64 >= moved_first);
    assert!(p.after.is_some());
    let never = || false;
    {
        let mut d = MoveDeps::new(&e.db.pg, &layer.cache, &connect, &save, &on_stage, &never);
        d.page_rows = 500;
        d.flush_rows = 2_000;
        d.log_rows = 1_000;
        assert!(move_to_cache(&d, &mut p).unwrap());
    }
    assert_eq!(p.step, "done");
    assert_eq!(machine_in_pg(&e), 0);
    assert_eq!(saved.lock().unwrap().step, "done");

    // Every value kept with its status and suggestion; people's decisions left in Postgres.
    let all = cached(&e, "true");
    assert_eq!(all.len() as i64, N);
    let by = |st: &str| all.iter().filter(|r| r["status"] == st).count() as i64;
    assert_eq!((by("auto"), by("review"), by("none")), (N * 3 / 5, N / 5, N / 5));
    let v7 = all.iter().find(|r| r["value_key"] == "v000007").unwrap();
    assert_eq!(
        (v7["field"].clone(), v7["value"].clone(), v7["status"].clone(), v7["rows_seen"].clone(), v7["run_id"].clone(), v7["batch"].clone(), v7["stage"].clone()),
        (json!("company"), json!("Value 7"), json!("auto"), json!(1), json!("00000000-0000-4000-8000-0000000000aa"), json!(1), json!(3))
    );
    assert_eq!(serde_json::from_str::<Value>(v7["suggestion"].as_str().unwrap()).unwrap(), json!({ "name": "Acme" }));
    assert!(v7["status_at"].as_i64().unwrap() > 0);
    let left: Vec<(String, String)> = e
        .pg(&format!("select value_key, status from {TABLE} order by value_key"), &[])
        .iter()
        .map(|r| (r["value_key"].as_str().unwrap().into(), r["status"].as_str().unwrap().into()))
        .collect();
    assert_eq!(left, vec![("d1".into(), "accepted".into()), ("d2".into(), "rejected".into()), ("d3".into(), "undone".into())]);

    // The sync log's copies cleared (decisions and each origin's newest entry kept); no delete captured for teammates.
    assert_eq!(p.log_deleted, N);
    assert_eq!(owner_count(&client, &format!("select count(*)::int as n from climbos_sync.changes where tbl = '{TABLE}'")), 3);
    assert_eq!(owner_count(&client, &format!("select count(*)::int as n from climbos_sync.changes where tbl = '{TABLE}' and op = 'delete'")), 0);
    assert_eq!(owner_count(&client, &format!("select count(*)::int as n from climbos_sync.versions where tbl = '{TABLE}'")), 3);
    assert_eq!(vector(), vector_before);

    // The apply step reads the cache: searches get every applied value and the accepted decision.
    let id = e.pg("insert into public.directory_jobs (kind, payload, progress) values ('directory_ai_clean', '{\"mode\":\"apply\"}', '{}') returning id::text as id", &[])[0]["id"].as_str().unwrap().to_string();
    run_job(&e, &id, false).unwrap();
    assert_eq!(status(&e, &id), "done");
    let ov = layer.sql().unwrap();
    let c = e.dir.model.connect().unwrap();
    let titles = c.rows(&format!("select key, seniority from {} order by key", ov.title.unwrap()), &[]).unwrap();
    // Auto titles plus the accepted d1; not the rejected d2.
    let auto_titles = cached(&e, &format!("field = {} and status = 'auto'", lit(Field::Title.as_str()))).len();
    assert_eq!(titles.len(), auto_titles + 1);
    assert_eq!(titles.iter().find(|t| t["key"] == "d1").map(|t| t["seniority"].clone()), Some(json!("head")));
    assert!(!titles.iter().any(|t| t["key"] == "d2"));
    // The undone place stays out.
    assert!(c.rows(&format!("select * from {} where key = 'd3'", ov.place.unwrap()), &[]).unwrap().is_empty());
    drop(c);

    // A bulk decision is one synced row.
    e.pg("insert into public.directory_clean_scopes (kind, field, decided_by) values ('undo', 'industry', $1)", &[json!(OWNER)]);
    assert_eq!(owner_count(&client, "select count(*)::int as n from climbos_sync.changes where tbl = 'public.directory_clean_scopes'"), 1);

    // Values a teammate's older climbOS syncs in are moved by the next job.
    let change = Change {
        hlc: "9999999999999-0000-mac-c".into(),
        origin: "mac-c".into(),
        tbl: TABLE.into(),
        pk: json!({ "field": "title", "value_key": "from-c" }),
        op: "upsert".into(),
        row: Some(json!({
            "field": "title", "value_key": "from-c", "value": "Jefe de compras", "suggestion": { "seniority": "head", "department": "procurement" }, "context": {},
            "cleaned_by": "rule", "confidence": 0.95, "model": "rules@1", "pipeline": "r1|e5:-|gl:-|qw:-", "stage": 3, "status": "auto", "reason": "", "rows_seen": 3,
            "first_dataset": null, "run_id": null, "batch": 1, "decided_by": null, "decided_at": null, "updated_at": crate::directory::types::iso_now(),
        })),
        cols: None,
        prev: None,
    };
    tauri::async_runtime::block_on(apply_changes(&client, &[change])).unwrap();
    assert_eq!(machine_in_pg(&e), 1);
    let id = queue_ai_clean_move(&e.db.pg, false).unwrap().expect("a move job");
    run_job(&e, &id, false).unwrap();
    let j = e.pg_one("select status, progress from public.directory_jobs where id = $1", &[json!(id)]);
    assert_eq!(j["status"], "done");
    assert_eq!((j["progress"]["move"]["moved"].clone(), j["progress"]["move"]["step"].clone()), (json!(1), json!("done")));
    assert_eq!(machine_in_pg(&e), 0);
    let from_c = cached(&e, "value_key = 'from-c'");
    assert_eq!((from_c[0]["status"].clone(), from_c[0]["rows_seen"].clone()), (json!("auto"), json!(3)));
    // Nothing left: no job queued at the next start.
    assert!(queue_ai_clean_move(&e.db.pg, false).unwrap().is_none());

    // A quit during the move pauses the job and the next launch carries on.
    e.pg(
        &format!(
            "insert into {TABLE} (field, value_key, value, suggestion, cleaned_by, confidence, model, pipeline, stage, status, rows_seen)
       select 'industry', 'q' || lpad(i::text, 6, '0'), 'More ' || i, '{{\"industry\":\"retail\"}}', 'rule', 0.9, 'rules@1', 'r1', 3, 'auto', 1 from generate_series(1, 300) i"
        ),
        &[],
    );
    let id = queue_ai_clean_move(&e.db.pg, false).unwrap().expect("a move job");
    let err = run_job(&e, &id, true).unwrap_err();
    assert!(err.contains("carries on"), "{err}");
    assert_eq!(status(&e, &id), "queued");
    run_job(&e, &id, false).unwrap();
    assert_eq!(status(&e, &id), "done");
    assert_eq!(machine_in_pg(&e), 0);
    assert_eq!(cached(&e, "value_key like 'q%'").len(), 300);
}
