//! Settings › This Mac › Background work (bgwork.rs): this Mac's setting and what background work is doing now.
//!
//!   GET  /__climbos/background-work          → { available, mode, decision: {speed, code, why}, pace, jobs }
//!   POST /__climbos/background-work {mode}   → the same, after saving ("paused" | "keep_fast" | "balanced" | "high")
//!
//! Anyone signed in on this Mac may change it: it's this Mac's own setting, stored in its data folder, never synced.
//! `jobs` lists the background work running now with its bar: the Directory AI clean-up and the local-AI duplicate
//! check (their directory_jobs progress), Common Crawl's rank file (its status file) and the models manager's work.

use serde_json::{json, Value};

use crate::api::{ApiError, Ctx, Reply, Request, Router};
use crate::bgwork::{self, Decision, Mode, Pace, Speed};

pub fn register(r: &mut Router) {
    r.any("/__climbos/background-work", background_work);
}

async fn background_work(req: Request) -> Result<Reply, ApiError> {
    req.caller.signed_in()?;
    match req.method.as_str() {
        "GET" => {}
        "POST" => {
            let body = req.json()?;
            let mode = body.get("mode").and_then(Value::as_str).and_then(Mode::parse).ok_or_else(|| ApiError::message(400, "Choose Paused, Keep my Mac fast, Balanced or High priority."))?;
            bgwork::set_mode(mode).map_err(|e| ApiError::message(500, e))?;
        }
        _ => return Err(super::method_not_allowed()),
    }
    let (decision, pace) = bgwork::now();
    Ok(Reply::ok(view(bgwork::mode(), &decision, &pace, jobs(&req.ctx, &decision).await)))
}

/// The page's answer.
pub fn view(mode: Mode, decision: &Decision, pace: &Pace, jobs: Vec<Value>) -> Value {
    json!({
        "available": true,
        "mode": mode.as_str(),
        "decision": decision,
        "pace": { "workers": pace.workers, "modelThreads": pace.model_threads, "batchShare": pace.batch_share, "rest": pace.rest, "backgroundQos": pace.background_qos },
        "jobs": jobs,
    })
}

fn speed_of(person: bool, decision: &Decision) -> (Speed, String) {
    if person {
        (Speed::Full, "Full speed: you started it".into())
    } else {
        (decision.speed, decision.why.clone())
    }
}

/// One running Directory job's line, from its saved progress.
pub fn directory_job(kind: &str, progress: &Value, person: bool, decision: &Decision) -> Value {
    let label = match kind {
        "directory_ai_clean" => "Directory AI clean-up",
        "directory_dup_ai" => "Duplicate check with local AI",
        other => other,
    };
    let (speed, why) = speed_of(person, decision);
    let text = |k: &str| progress.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
    json!({
        "key": kind,
        "label": label,
        "stage": text("stage"),
        "detail": text("detail"),
        "percent": progress.get("percent").and_then(Value::as_f64),
        "slow": text("slow").filter(|s| !s.starts_with("Slowed") && !s.starts_with("Half speed")),
        "paused": text("paused"),
        "speed": speed,
        "why": why,
    })
}

/// The rank file's line while it's under way (downloading, indexing, checking, paused).
pub fn rank_job(status: &Value, decision: &Decision) -> Option<Value> {
    let state = status.get("state").and_then(Value::as_str)?;
    if !matches!(state, "downloading" | "building" | "checking" | "paused") {
        return None;
    }
    let paused = (state == "paused").then(|| status.get("reason").and_then(Value::as_str).unwrap_or("Paused").to_string());
    Some(json!({
        "key": "ranks",
        "label": "Common Crawl rank file",
        "stage": match state { "downloading" => "Downloading", "building" => "Indexing", "checking" => "Checking for a new file", _ => "Paused" },
        "detail": status.get("detail").and_then(Value::as_str),
        "percent": status.get("percent").and_then(Value::as_f64),
        "slow": Value::Null,
        "paused": paused,
        "speed": decision.speed,
        "why": decision.why,
    }))
}

async fn jobs(ctx: &Ctx, decision: &Decision) -> Vec<Value> {
    let mut out = vec![];
    let rows = ctx
        .query(
            "select kind, progress, requested_by is not null as person from public.directory_jobs where status = 'running' and kind in ('directory_ai_clean', 'directory_dup_ai') order by created_at",
            &[],
        )
        .await
        .unwrap_or_default();
    for r in rows {
        let progress = match &r["progress"] {
            Value::String(s) => serde_json::from_str(s).unwrap_or(Value::Null),
            v => v.clone(),
        };
        out.push(directory_job(r["kind"].as_str().unwrap_or_default(), &progress, r["person"] == json!(true), decision));
    }
    let ranks = crate::api::endpoints::ranks::RankStore::for_data(&ctx.data_dir).status();
    out.extend(rank_job(&ranks, decision));
    // The models manager's own work (a download, a quality check): whoever started it, so no speed is claimed.
    if let Some(w) = crate::native_models::manager().and_then(|m| m.work()) {
        let percent = (w.total > 0).then(|| (w.done as f64 / w.total as f64 * 100.0).min(100.0));
        out.push(json!({ "key": "models", "label": format!("Local AI model: {}", w.label), "stage": Value::Null, "detail": w.what, "percent": percent, "slow": w.slow, "paused": Value::Null, "speed": Value::Null, "why": Value::Null }));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dec(speed: Speed, why: &str) -> Decision {
        Decision { speed, code: "x", why: why.into() }
    }

    #[test]
    fn a_background_job_shows_the_decisions_speed_and_one_the_person_started_full_speed() {
        let slow = dec(Speed::Slow, "Slowed: you're using the Mac");
        let p = json!({ "stage": "Model pass", "detail": "1,200 of 9,000 values", "percent": 41.5, "slow": "Slowed: you're using the Mac" });
        let j = directory_job("directory_ai_clean", &p, false, &slow);
        assert_eq!(j["label"], "Directory AI clean-up");
        assert_eq!((j["speed"].clone(), j["why"].clone(), j["percent"].clone()), (json!("slow"), json!("Slowed: you're using the Mac"), json!(41.5)));
        // The pace's note isn't repeated as "what's slow".
        assert_eq!(j["slow"], Value::Null);
        let j = directory_job("directory_ai_clean", &json!({ "slow": "titles by e5 is slow right now (90 ms a value)" }), true, &slow);
        assert_eq!((j["speed"].clone(), j["why"].clone()), (json!("full"), json!("Full speed: you started it")));
        assert_eq!(j["slow"], "titles by e5 is slow right now (90 ms a value)");
        assert_eq!(directory_job("directory_dup_ai", &json!({}), false, &slow)["label"], "Duplicate check with local AI");
    }

    #[test]
    fn the_rank_file_shows_only_while_under_way() {
        let full = dec(Speed::Full, "Full speed: idle and plugged in");
        assert_eq!(rank_job(&json!({ "state": "ready" }), &full), None);
        assert_eq!(rank_job(&json!({ "state": "waiting", "detail": "Waits for Wi-Fi" }), &full), None);
        let j = rank_job(&json!({ "state": "downloading", "percent": 12.0, "detail": "0.3 of 2.5 GB" }), &full).unwrap();
        assert_eq!((j["stage"].clone(), j["percent"].clone(), j["speed"].clone()), (json!("Downloading"), json!(12.0), json!("full")));
        let j = rank_job(&json!({ "state": "paused", "reason": "Paused by you", "percent": 40.0 }), &full).unwrap();
        assert_eq!(j["paused"], "Paused by you");
    }

    #[test]
    fn the_view_names_the_mode_and_the_pace() {
        let v = view(Mode::Balanced, &dec(Speed::Moderate, "Half speed: you're using the Mac"), &Pace::for_speed(Speed::Moderate, 8), vec![]);
        assert_eq!((v["mode"].clone(), v["decision"]["speed"].clone(), v["pace"]["workers"].clone(), v["pace"]["modelThreads"].clone()), (json!("balanced"), json!("moderate"), json!(4), json!(4)));
    }
}
