//! The directory_dup_ai job: local AI for duplicates as its own resumable phase. Queued by the scheduler (mod.rs
//! install) only while background work isn't stopped (bgwork.rs; slow while the Mac is in use), the switch is on and there is work: a part whose quality check
//! is missing or out of date, or possible duplicates in the 70–94% band the pair check hasn't looked at. It runs the
//! stale checks, then the pair check (merged.rs assist_open_pairs, which records each pair it looked at), and stops as
//! as soon as background work stops (paused, too hot, battery under 10%) or another Directory job waits; the next run
//! carries on.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use climbos_directory::local::matching::match_hooks;

use super::{gate, provider, refresh_hooks, Provider, KIND};
use crate::directory::bulk::{claim_job, done_progress, job_done, job_failed};
use crate::directory::merged::DirectoryModel;
use crate::directory::pg::Pg;
use crate::directory::rpc::{directory_job_id, opt_str, Progress, Ticker, DIRECTORY_JOB_PROGRESS_SQL};
use crate::directory::types::{en_gb, JobCtx};
use crate::directory::LocalDirectory;

/// The review band's pairs the pair check hasn't looked at (merged.rs assist_open_pairs reads the same).
const WAITING_SQL: &str = "select count(*)::int as n from public.directory_match_candidates c where c.status = 'open' and c.record_type = 'person'
  and c.a_id is not null and c.b_id is not null and c.score >= 0.7 and c.score < 0.95
  and not exists (select 1 from climbos_local.directory_match_assist x where x.record_type = c.record_type and x.a_key = c.a_key and x.b_key = c.b_key)";

fn count(pg: &Pg, sql: &str, params: &[Value]) -> i64 {
    pg.value(sql, params, "n").ok().and_then(|v| v.as_i64()).unwrap_or(0)
}

/// Pairs waiting for the pair check.
pub fn waiting_pairs(pg: &Pg) -> i64 {
    count(pg, WAITING_SQL, &[])
}

/// Whether there's work for local AI now: a stale quality check, or pairs waiting with the pair check switched on.
pub fn due(p: &Provider) -> bool {
    let installed = p.models.installed();
    if !gate::stale_parts(&installed, &gate::load(&p.pg)).is_empty() {
        return true;
    }
    match_hooks().pair_assist.is_some() && waiting_pairs(&p.pg) > 0
}

/// Queues the job when the switch is on, background work isn't stopped (bgwork.rs), no Directory job is queued or running, and
/// there is work. Returns the new job's id.
pub fn queue_if_due(p: &Provider) -> Result<Option<String>, String> {
    if !p.switched_on() || (p.ready)().is_err() {
        return Ok(None);
    }
    if count(&p.pg, "select count(*)::int as n from public.directory_jobs where status in ('queued', 'running')", &[]) > 0 || !due(p) {
        return Ok(None);
    }
    let id = p.pg.value(
        "insert into public.directory_jobs (kind, payload, progress) values ($1, '{}'::jsonb, $2::jsonb) returning id::text as id",
        &[json!(KIND), json!(json!({ "stage": "Waiting to start", "detail": "Checking possible duplicates with local AI in the background", "percent": 0 }).to_string())],
        "id",
    )?;
    let id = id.as_str().unwrap_or_default().to_string();
    let _ = p.pg.query("select public.dispatch_directory_job($1::uuid)", &[json!(id)]);
    Ok(Some(id))
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct DupAiResult {
    /// Quality checks run this time.
    pub checked: Vec<String>,
    /// Pairs the pair check looked at this time.
    pub looked: u64,
    /// Still waiting.
    pub waiting: i64,
    /// Why it stopped early, when it did.
    pub paused: Option<String>,
    pub ms: u64,
}

pub fn summary(r: &DupAiResult) -> String {
    let mut parts = vec![];
    if !r.checked.is_empty() {
        parts.push(format!("Quality check run for {}", r.checked.join(", ")));
    }
    parts.push(format!("local AI looked at {} {}", en_gb(r.looked as f64), if r.looked == 1 { "pair" } else { "pairs" }));
    if r.waiting > 0 {
        parts.push(format!("{} still waiting", en_gb(r.waiting as f64)));
    }
    let mut s = parts.join("; ");
    if let Some(c) = s.get(0..1) {
        s = c.to_uppercase() + &s[1..];
    }
    match &r.paused {
        Some(why) => format!("{s}. Paused: {why}; it carries on later."),
        None => format!("{s}."),
    }
}

/// What the job reports to its bar: (stage, detail, slow or None, percent).
pub type Say = Arc<dyn Fn(&str, &str, Option<&str>, f64) + Send + Sync>;

/// The work itself: stale quality checks, then the pair check. Ok(result, finished).
pub fn work(p: &Arc<Provider>, model: &DirectoryModel, say: Say, stop: &dyn Fn() -> bool) -> Result<(DupAiResult, bool), String> {
    let mut r = DupAiResult::default();
    let installed = p.models.installed();
    r.checked = gate::stale_parts(&installed, &gate::load(&p.pg)).into_iter().map(str::to_string).collect();
    let pairs_share = if r.checked.is_empty() { 0.0 } else { 30.0 };
    if !r.checked.is_empty() {
        let on = |what: &str, slow: Option<&str>, share: f64| say("Quality check", what, slow, share * pairs_share);
        if !gate::run_stale(&p.pg, p.models.as_ref(), &on, stop)? {
            return Ok((r, false));
        }
        refresh_hooks(p);
    }
    let Some(llm) = super::active().pairs else {
        r.waiting = waiting_pairs(&p.pg);
        return Ok((r, true));
    };
    let label = installed.llms.iter().find(|l| l.name == llm).map_or(llm.clone(), |l| l.label.clone());
    // Progress per pair: the merged model reports per batch, the pair check per pair inside it.
    let state = Arc::new(Mutex::new((0usize, 0usize, 0usize, 0.0f64)));
    let total0 = waiting_pairs(&p.pg).max(0) as usize;
    let show = {
        let state = state.clone();
        let say = say.clone();
        move || {
            let (base, total, inner, secs) = *state.lock().unwrap_or_else(|e| e.into_inner());
            let done = base + inner;
            let total = total.max(done).max(1);
            let left = total.saturating_sub(done) as f64 * secs;
            let slow = (secs > 0.0).then(|| {
                format!(
                    "{label} reads both records of each pair: {} a pair{}",
                    gate::time_text(secs),
                    if left >= 60.0 { format!(", about {} min left", (left / 60.0).round()) } else { String::new() }
                )
            });
            say("Checking pairs with local AI", &format!("{} of {} pairs looked at", en_gb(done as f64), en_gb(total as f64)), slow.as_deref(), pairs_share + (100.0 - pairs_share) * done as f64 / total as f64);
        }
    };
    {
        let mut s = state.lock().unwrap_or_else(|e| e.into_inner());
        s.1 = total0;
    }
    show();
    let st = state.clone();
    let show2 = show.clone();
    p.on_pair(Some(Arc::new(move |inner, secs| {
        {
            let mut s = st.lock().unwrap_or_else(|e| e.into_inner());
            s.2 = inner;
            s.3 = secs;
        }
        show2();
    })));
    let on = |done: usize, total: usize| {
        {
            let mut s = state.lock().unwrap_or_else(|e| e.into_inner());
            s.0 = done;
            s.1 = total;
            s.2 = 0;
        }
        show();
    };
    let out = model.assist_open_pairs(&on, Some(stop));
    p.on_pair(None);
    r.looked = out? as u64;
    r.waiting = waiting_pairs(&p.pg);
    Ok((r, !stop() && (p.ready)().is_ok()))
}

/// The directory_dup_ai job, with a live bar.
pub fn task(dir: &Arc<LocalDirectory>, payload: &Value, ctx: &JobCtx) -> Result<(), String> {
    run(&dir.pg, &dir.model, payload, ctx, Duration::from_millis(500))
}

pub fn run(pg: &Pg, model: &DirectoryModel, payload: &Value, ctx: &JobCtx, every: Duration) -> Result<(), String> {
    let Some(id) = directory_job_id(payload) else { return Ok(()) };
    let Some((job_id, _, _)) = claim_job(pg, &id, KIND)? else { return Ok(()) };
    let p = Progress::new(json!({ "stage": "Checking possible duplicates with local AI", "detail": "Starting", "percent": 0, "history": [] }));
    let Some(prov) = provider() else {
        return job_done(pg, &job_id, &done_progress(&p, "Local AI runs in the climbOS app only.".into(), &DupAiResult::default()));
    };
    let snap = p.clone();
    let mut ticker = Ticker::start(pg, DIRECTORY_JOB_PROGRESS_SQL, &job_id, every, Arc::new(move || snap.get()));
    let t0 = Instant::now();
    let bar = p.clone();
    let say: Say = Arc::new(move |stage: &str, detail: &str, slow: Option<&str>, percent: f64| {
        bar.step(stage, detail, percent, (t0.elapsed().as_millis() as f64 / 1000.0).round() as u64);
        bar.set("slow", slow.map_or(Value::Null, |s| json!(s)));
    });
    // Why it stops early: someone used the Mac or unplugged it, or another Directory job waits its turn.
    let why_stop: Mutex<Option<String>> = Mutex::new(None);
    let stop = || {
        if ticker.stopped() || ctx.aborted() {
            return true;
        }
        let why = (prov.ready)().err().or_else(|| {
            let others = pg
                .value("select count(*)::int as n from public.directory_jobs where status = 'queued' and kind <> $1 and id <> $2::uuid", &[json!(KIND), json!(job_id)], "n")
                .ok()
                .and_then(|v| v.as_i64())
                .unwrap_or(0);
            (others > 0).then(|| "another Directory job is waiting".to_string())
        });
        let stopped = why.is_some();
        if stopped {
            *why_stop.lock().unwrap_or_else(|e| e.into_inner()) = why;
        }
        stopped
    };
    let out = if !prov.switched_on() { Ok((DupAiResult::default(), true)) } else { work(&prov, model, say, &stop) };
    let stopped = ticker.stopped();
    let paused = why_stop.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(why) = &paused {
        p.set("paused", json!(why));
    }
    ticker.finish();
    match out {
        Ok((mut result, finished)) => {
            result.ms = t0.elapsed().as_millis() as u64;
            if stopped && !finished {
                return Ok(());
            }
            if !finished && paused.is_none() && ctx.aborted() {
                return job_failed(pg, &job_id, ctx, "climbOS is closing: local AI carries on next time.".into(), &p.get());
            }
            result.paused = paused;
            let mut done = done_progress(&p, summary(&result), &result);
            if let Some(o) = done.as_object_mut() {
                o.remove("slow");
            }
            job_done(pg, &job_id, &done)
        }
        Err(_) if stopped => Ok(()),
        Err(e) => job_failed(pg, &job_id, ctx, e, &p.get()),
    }
}

/// The latest directory_dup_ai job's id and status (tests).
pub fn latest(pg: &Pg) -> Option<(String, String)> {
    let r = pg.query("select id::text as id, status from public.directory_jobs where kind = $1 order by created_at desc limit 1", &[json!(KIND)]).ok()?;
    let r = r.first()?;
    Some((opt_str(r.get("id"))?, opt_str(r.get("status"))?))
}
