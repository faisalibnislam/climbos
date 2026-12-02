use super::*;
use crate::db::testing::TempCluster;
use std::sync::atomic::AtomicUsize;

fn block<F: Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

async fn rows(db: &Service, sql: &str) -> Vec<tokio_postgres::Row> {
    db.client().await.unwrap().query(sql, &[]).await.unwrap()
}

async fn wait_until<F: Fn() -> Fut, Fut: Future<Output = bool>>(what: &str, f: F) {
    let t0 = Instant::now();
    while !f().await {
        assert!(t0.elapsed() < Duration::from_secs(20), "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn count(db: &Service, sql: &str) -> i64 {
    rows(db, sql).await[0].get::<_, i64>(0)
}

fn quick() -> RunnerOptions {
    RunnerOptions { poll: Duration::from_millis(50), cancel_grace: Duration::from_millis(300), ..RunnerOptions::default() }
}

#[test]
fn the_schema_is_jobs_core_ts() {
    let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/engine/jobs-core.ts")).unwrap();
    assert!(ts.contains(&format!("export const JOBS_SCHEMA = `{JOBS_SCHEMA}`;")), "JOBS_SCHEMA differs from jobs-core.ts");
}

#[test]
fn crontab_lines_parse_like_graphile_worker() {
    let lines = parse_crontab(&[
        "# comment".into(),
        "17 * * * * data_housekeeping ?max=1&jobKey=data_housekeeping".into(),
        "*/15 9-17 * * 1-5 workday ?queue=q&jobKeyMode=preserve_run_at".into(),
        "0 0 * * 7 sunday".into(),
        "nonsense".into(),
    ]);
    assert_eq!(lines.len(), 3);
    assert_eq!((lines[0].task.as_str(), lines[0].max, lines[0].job_key.as_deref()), ("data_housekeeping", Some(1), Some("data_housekeeping")));
    assert!(lines[1].preserve);
    assert_eq!(lines[1].queue.as_deref(), Some("q"));
    let at = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap();
    assert!(cron_matches(&lines[0], &at("2026-12-03T10:17:00+00:00")));
    assert!(!cron_matches(&lines[0], &at("2026-12-03T10:18:00+00:00")));
    // Thursday 09:45 yes, 18:00 no, Saturday no.
    assert!(cron_matches(&lines[1], &at("2026-12-03T09:45:00+00:00")));
    assert!(!cron_matches(&lines[1], &at("2026-12-03T18:00:00+00:00")));
    assert!(!cron_matches(&lines[1], &at("2026-12-05T09:45:00+00:00")));
    // Sunday written as 7.
    assert!(cron_matches(&lines[2], &at("2026-12-06T00:00:00+00:00")));
}

/// Kinds that record what ran, and wait or fail on request through their payload.
fn registry(ran: Arc<Mutex<Vec<String>>>, live: Arc<AtomicUsize>, peak: Arc<AtomicUsize>) -> Registry {
    let mut reg = Registry::default();
    for kind in ["k_a", "k_b", "k_slow", "k_fail", "k_stubborn"] {
        let (ran, live, peak) = (ran.clone(), live.clone(), peak.clone());
        reg.task(kind, move |job: Job| {
            let (ran, live, peak) = (ran.clone(), live.clone(), peak.clone());
            async move {
                let now = live.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                ran.lock().unwrap().push(format!("{}:{}", job.kind, job.payload["n"]));
                let out = match job.kind.as_str() {
                    "k_slow" => {
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_millis(job.payload["ms"].as_u64().unwrap_or(300))) => Ok(()),
                            _ = job.abort.aborted() => Err("stopped".to_string()),
                        }
                    }
                    // Ignores its stop signal.
                    "k_stubborn" => {
                        tokio::time::sleep(Duration::from_secs(3)).await;
                        Ok(())
                    }
                    "k_fail" => Err("it broke".to_string()),
                    _ => Ok(()),
                };
                live.fetch_sub(1, Ordering::SeqCst);
                out
            }
        });
    }
    reg.crontab = vec!["* * * * * k_a ?jobKey=cron_a&max=3".into()];
    reg
}

#[test]
fn runs_claims_retries_queues_and_stops() {
    let Some(cluster) = TempCluster::start() else { return };
    block(async {
        let db = cluster.service().await;
        let ran = Arc::new(Mutex::new(Vec::new()));
        let (live, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let gave_up = Arc::new(Mutex::new(Vec::<String>::new()));
        let g = gave_up.clone();
        let opts = RunnerOptions { on_gave_up: Arc::new(move |k, n, e| g.lock().unwrap().push(format!("{k} {n} {e}"))), ..quick() };
        let runner = Runner::new(db.clone(), registry(ran.clone(), live.clone(), peak.clone()), opts);
        // A kind the window runs, and a stale lock of the window's: the Rust runner leaves both alone.
        let c = db.client().await.unwrap();
        c.batch_execute(JOBS_SCHEMA).await.unwrap();
        c.batch_execute("insert into graphile_worker.local_jobs (task_identifier, locked_at) values ('window_kind', null), ('window_busy', now())").await.unwrap();
        runner.start().await.unwrap();

        // Plain jobs run and are deleted.
        runner.add("k_a", &json!({ "n": 1 }), None, None).await.unwrap();
        runner.add("k_b", &json!({ "n": 2 }), None, None).await.unwrap();
        wait_until("two jobs done", || async { count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier like 'k_%'").await == 0 }).await;
        assert_eq!(count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'window_kind' and locked_at is null").await, 1);
        assert_eq!(count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'window_busy' and locked_at is not null").await, 1);

        // One queue at a time: three slow jobs on `directory` never overlap; another queue runs beside them.
        peak.store(0, Ordering::SeqCst);
        for n in 0..3 {
            runner.add("k_slow", &json!({ "n": n, "ms": 150 }), Some("directory"), None).await.unwrap();
        }
        runner.add("k_slow", &json!({ "n": 9, "ms": 150 }), Some("directory_light"), None).await.unwrap();
        wait_until("queued jobs done", || async { count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'k_slow'").await == 0 }).await;
        assert_eq!(peak.load(Ordering::SeqCst), 2, "the light lane runs beside the long one, never two of one queue");

        // A queue busy in the other runner (a locked row of that queue) holds this runner's jobs of that queue back.
        c.batch_execute("insert into graphile_worker.local_jobs (task_identifier, queue_name, locked_at) values ('window_dir', 'directory', now())").await.unwrap();
        runner.add("k_a", &json!({ "n": 3 }), Some("directory"), None).await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'k_a'").await, 1);
        c.batch_execute("delete from graphile_worker.local_jobs where task_identifier = 'window_dir'").await.unwrap();
        c.batch_execute("select pg_notify('climbos_jobs', '')").await.unwrap();
        wait_until("held job ran", || async { count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'k_a'").await == 0 }).await;

        // Failures back off (exp(attempts) seconds) and the last attempt is reported once.
        c.batch_execute("select graphile_worker.add_job('k_fail', '{\"n\":4}'::json, max_attempts => 2)").await.unwrap();
        wait_until("first failure", || async { count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'k_fail' and attempts = 1 and locked_at is null").await == 1 }).await;
        let r = rows(&db, "select last_error, extract(epoch from run_at - now())::float8 from graphile_worker.local_jobs where task_identifier = 'k_fail'").await;
        assert_eq!(r[0].get::<_, String>(0), "it broke");
        assert!(r[0].get::<_, f64>(1) > 1.0, "retried later, not at once");
        assert!(gave_up.lock().unwrap().is_empty());
        c.batch_execute("update graphile_worker.local_jobs set run_at = now() where task_identifier = 'k_fail'; select pg_notify('climbos_jobs', '')").await.unwrap();
        wait_until("gave up", || async { !gave_up.lock().unwrap().is_empty() }).await;
        assert_eq!(gave_up.lock().unwrap().clone(), vec!["k_fail 2 it broke".to_string()]);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(count(&db, "select count(*) from graphile_worker.local_jobs where task_identifier = 'k_fail' and attempts = 2").await, 1, "no attempts left: stays, not run again");

        // Cancel: a run that stops on its signal is handed back without using an attempt.
        runner.add("k_slow", &json!({ "n": 5, "ms": 10_000 }), None, Some("slow5")).await.unwrap();
        wait_until("slow job running", || async { runner.list().iter().any(|j| j.kind == "k_slow") }).await;
        runner.pause();
        assert_eq!(runner.cancel(|j| j.kind == "k_slow").await, 1);
        let r = rows(&db, "select attempts, locked_at is null, last_error from graphile_worker.local_jobs where key = 'slow5'").await;
        assert_eq!((r[0].get::<_, i32>(0), r[0].get::<_, bool>(1), r[0].get::<_, String>(2)), (0, true, "stopped".to_string()));

        // A run that ignores its signal is let go after the grace time and its job handed back.
        c.batch_execute("delete from graphile_worker.local_jobs where key = 'slow5'").await.unwrap();
        runner.resume();
        runner.add("k_stubborn", &json!({ "n": 6 }), None, Some("stubborn")).await.unwrap();
        wait_until("stubborn running", || async { runner.list().iter().any(|j| j.kind == "k_stubborn") }).await;
        runner.pause();
        let t0 = Instant::now();
        runner.cancel(|_| true).await;
        assert!(t0.elapsed() < Duration::from_secs(2));
        assert!(runner.list().is_empty());
        let r = rows(&db, "select attempts, locked_at is null, last_error from graphile_worker.local_jobs where key = 'stubborn'").await;
        assert_eq!((r[0].get::<_, i32>(0), r[0].get::<_, bool>(1), r[0].get::<_, String>(2)), (0, true, "Cancelled; handed back".to_string()));
        // Its late finish doesn't touch the job.
        tokio::time::sleep(Duration::from_millis(3200)).await;
        assert_eq!(count(&db, "select count(*) from graphile_worker.local_jobs where key = 'stubborn'").await, 1);

        // Cron: queued only while the lease says so, with Graphile Worker's payload and job key.
        let at = chrono::DateTime::parse_from_rfc3339("2026-12-03T10:17:00+00:00").unwrap();
        assert_eq!(runner.queue_cron(at).await.unwrap(), 1);
        let r = rows(&db, "select payload::text, max_attempts from graphile_worker.local_jobs where key = 'cron_a'").await;
        assert_eq!(r[0].get::<_, String>(0), r#"{"_cron": {"ts": "2026-12-03T10:17:00.000Z"}}"#);
        assert_eq!(r[0].get::<_, i32>(1), 3);
        runner.stop(Duration::from_millis(300)).await;
    });
}

#[test]
fn two_runners_never_run_a_job_twice() {
    let Some(cluster) = TempCluster::start() else { return };
    block(async {
        let db = cluster.service().await;
        let ran = Arc::new(Mutex::new(Vec::new()));
        let mk = || Runner::new(db.clone(), registry(ran.clone(), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0))), RunnerOptions { cron_enabled: Arc::new(|| false), ..quick() });
        let (a, b) = (mk(), mk());
        a.start().await.unwrap();
        b.start().await.unwrap();
        assert_eq!(a.queue_cron(chrono::Local::now()).await.unwrap(), 0, "no lease, no cron");
        let c = db.client().await.unwrap();
        c.batch_execute("insert into graphile_worker.local_jobs (task_identifier, payload) select 'k_a', jsonb_build_object('n', g) from generate_series(1, 60) g; select pg_notify('climbos_jobs', '')").await.unwrap();
        wait_until("all done", || async { count(&db, "select count(*) from graphile_worker.local_jobs").await == 0 }).await;
        let mut seen = ran.lock().unwrap().clone();
        seen.sort();
        let before = seen.len();
        seen.dedup();
        assert_eq!((before, seen.len()), (60, 60));
        a.stop(Duration::from_millis(100)).await;
        b.stop(Duration::from_millis(100)).await;
    });
}
