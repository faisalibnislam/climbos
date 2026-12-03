//! The quality gate of local AI for duplicates, run on this Mac with its own models (the labelled cases are
//! climbos_directory::local::dup_ai's): e5 on title pairs, GLiNER on names, and Qwen on record pairs, smallest model
//! first until one passes. A part's hook is set only once it passed for the model versions installed now; a new
//! version is checked again.

use std::collections::HashMap;
use std::time::Instant;

use serde_json::{json, Value};

use climbos_directory::local::dup_ai::{
    looks_like_person, pair_case, pair_prompt, pair_schema, read_pair_answer, score_names, score_pairs, score_titles, title_text, cosine, GateScore, PairReading, GATE_PASS_RATE,
    NAME_CASES, PAIR_CASES, PAIR_SYSTEM, TITLE_CASES,
};

use super::{DupModels, Installed, Llm};
use crate::directory::pg::Pg;

/// One part's last check on this Mac.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PartResult {
    pub passed: bool,
    /// The language model chosen (the pair check), or the model checked.
    pub model: Option<String>,
    /// The installed versions it was checked with (versions_of).
    pub versions: String,
    pub pass_rate: f64,
    pub examples: i64,
    pub why: String,
    /// Each language model tried (the pair check): name, passed, pass rate, why.
    pub tried: Value,
    pub checked_at: Option<String>,
}

/// The versions a part depends on, as one string ("" when its model isn't installed).
pub fn versions_of(part: &str, i: &Installed) -> String {
    match part {
        "titles" => i.embed.as_ref().map(|v| format!("e5:{v}")).unwrap_or_default(),
        "names" => i.people.as_ref().map(|v| format!("gl:{v}")).unwrap_or_default(),
        "pairs" => i.llms.iter().map(|l| format!("{}:{}", l.name, l.version)).collect::<Vec<_>>().join(","),
        _ => String::new(),
    }
}

/// Every part's last check.
pub fn load(pg: &Pg) -> HashMap<String, PartResult> {
    let rows = pg
        .query("select part, passed, model, versions, pass_rate, examples, why, tried, checked_at::text as checked_at from climbos_local.directory_dup_ai_gate", &[])
        .unwrap_or_default();
    rows.into_iter()
        .filter_map(|r| {
            let part = r.get("part")?.as_str()?.to_string();
            Some((
                part,
                PartResult {
                    passed: r.get("passed").and_then(Value::as_bool).unwrap_or(false),
                    model: r.get("model").and_then(Value::as_str).map(str::to_string),
                    versions: r.get("versions").and_then(Value::as_str).unwrap_or_default().to_string(),
                    pass_rate: r.get("pass_rate").and_then(Value::as_f64).unwrap_or(0.0),
                    examples: r.get("examples").and_then(Value::as_i64).unwrap_or(0),
                    why: r.get("why").and_then(Value::as_str).unwrap_or_default().to_string(),
                    tried: r.get("tried").cloned().unwrap_or(json!([])),
                    checked_at: r.get("checked_at").and_then(Value::as_str).map(str::to_string),
                },
            ))
        })
        .collect()
}

pub fn save(pg: &Pg, part: &str, r: &PartResult) -> Result<(), String> {
    pg.query(
        "insert into climbos_local.directory_dup_ai_gate (part, passed, model, versions, pass_rate, examples, why, tried, checked_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, now())
         on conflict (part) do update set passed = excluded.passed, model = excluded.model, versions = excluded.versions, pass_rate = excluded.pass_rate,
           examples = excluded.examples, why = excluded.why, tried = excluded.tried, checked_at = now()",
        &[json!(part), json!(r.passed), json!(r.model), json!(r.versions), json!(r.pass_rate), json!(r.examples), json!(r.why), json!(r.tried.to_string())],
    )?;
    Ok(())
}

/// The parts whose model is installed but that weren't checked with the versions installed now, in the order they run.
pub fn stale_parts(i: &Installed, gates: &HashMap<String, PartResult>) -> Vec<&'static str> {
    ["titles", "names", "pairs"]
        .into_iter()
        .filter(|p| {
            let v = versions_of(p, i);
            !v.is_empty() && gates.get(*p).is_none_or(|g| g.versions != v)
        })
        .collect()
}

/// What a check reports while it runs: (what is happening, what is slow or None, share done 0–1).
pub type Say<'a> = &'a dyn Fn(&str, Option<&str>, f64);

fn per_item(t0: Instant, n: usize) -> f64 {
    if n == 0 {
        0.0
    } else {
        t0.elapsed().as_secs_f64() / n as f64
    }
}

/// "about 40 ms" / "about 3.2 s".
pub fn time_text(secs: f64) -> String {
    if secs < 1.0 {
        format!("about {} ms", (secs * 1000.0).round().max(1.0))
    } else if secs < 10.0 {
        format!("about {:.1} s", secs)
    } else {
        format!("about {} s", secs.round())
    }
}

/// e5 on the labelled titles. None when stopped.
pub fn run_titles(m: &dyn DupModels, say: Say, stop: &dyn Fn() -> bool) -> Option<GateScore> {
    let t0 = Instant::now();
    let mut sims = vec![];
    for (i, c) in TITLE_CASES.iter().enumerate() {
        if stop() {
            return None;
        }
        let slow = (i > 0).then(|| format!("e5 takes {} a title pair", time_text(per_item(t0, i))));
        say(&format!("e5 on labelled job titles: {} of {}", i + 1, TITLE_CASES.len()), slow.as_deref(), i as f64 / TITLE_CASES.len() as f64);
        let v = m.embed(&[title_text(c.a), title_text(c.b)]).ok();
        sims.push(v.filter(|v| v.len() == 2).map(|v| cosine(&v[0], &v[1])));
    }
    Some(score_titles(&sims))
}

/// GLiNER on the labelled names. None when stopped.
pub fn run_names(m: &dyn DupModels, say: Say, stop: &dyn Fn() -> bool) -> Option<GateScore> {
    let t0 = Instant::now();
    let mut answers = vec![];
    for (i, c) in NAME_CASES.iter().enumerate() {
        if stop() {
            return None;
        }
        let slow = (i > 0).then(|| format!("GLiNER takes {} a name", time_text(per_item(t0, i))));
        say(&format!("GLiNER on labelled names: {} of {}", i + 1, NAME_CASES.len()), slow.as_deref(), i as f64 / NAME_CASES.len() as f64);
        answers.push(m.people(c.name).ok().and_then(|s| looks_like_person(c.name, &s)));
    }
    Some(score_names(&answers))
}

/// Qwen on the labelled pairs, smallest model first until one passes: (the chosen model, its score, every model
/// tried). A model stops early once it can no longer pass. None when stopped.
pub fn run_pairs(m: &dyn DupModels, llms: &[Llm], say: Say, stop: &dyn Fn() -> bool) -> Option<(Option<String>, Option<GateScore>, Vec<Value>)> {
    let mut tried = vec![];
    let mut best: Option<GateScore> = None;
    let total = PAIR_CASES.len();
    let need = (GATE_PASS_RATE * total as f64).ceil() as usize;
    for (k, llm) in llms.iter().enumerate() {
        let t0 = Instant::now();
        let mut readings: Vec<Option<PairReading>> = vec![];
        let mut gave_up = false;
        for i in 0..total {
            if stop() {
                return None;
            }
            let slow = (i > 0).then(|| format!("{} reads both records: {} a pair", llm.label, time_text(per_item(t0, i))));
            let share = (k as f64 + i as f64 / total as f64) / llms.len() as f64;
            say(&format!("{} on labelled duplicate pairs: {} of {} (model {} of {})", llm.label, i + 1, total, k + 1, llms.len()), slow.as_deref(), share);
            let p = pair_case(i);
            let v = m.generate_json(&llm.name, &pair_prompt(&p), &pair_schema(), PAIR_SYSTEM, 120).ok().flatten();
            readings.push(v.as_ref().and_then(read_pair_answer));
            let s = score_pairs(&readings);
            let can_still = s.right + (total - readings.len()) >= need;
            if s.harmful > 0 || !can_still {
                gave_up = true;
                break;
            }
        }
        // Pairs not reached count as unanswered.
        let mut full = readings.clone();
        full.resize(total, None);
        let s = score_pairs(&full);
        tried.push(json!({ "model": llm.name, "label": llm.label, "passed": s.passed, "pass_rate": s.pass_rate, "why": s.why, "stopped_early": gave_up, "secs_a_pair": per_item(t0, readings.len()) }));
        if s.passed {
            return Some((Some(llm.name.clone()), Some(s), tried));
        }
        if best.as_ref().is_none_or(|b| s.pass_rate > b.pass_rate) {
            best = Some(s);
        }
    }
    Some((None, best, tried))
}

/// Runs every stale part and saves each result. Returns false when stopped part way.
pub fn run_stale(pg: &Pg, m: &dyn DupModels, say: Say, stop: &dyn Fn() -> bool) -> Result<bool, String> {
    let installed = m.installed();
    let stale = stale_parts(&installed, &load(pg));
    let n = stale.len().max(1) as f64;
    for (k, part) in stale.iter().enumerate() {
        let sub = |what: &str, slow: Option<&str>, share: f64| say(&format!("Quality check: {what}"), slow, (k as f64 + share) / n);
        let versions = versions_of(part, &installed);
        let result = match *part {
            "titles" => run_titles(m, &sub, stop).map(|s| PartResult { passed: s.passed, model: Some("e5-small".into()), versions, pass_rate: s.pass_rate, examples: s.examples as i64, why: s.why, ..Default::default() }),
            "names" => run_names(m, &sub, stop).map(|s| PartResult { passed: s.passed, model: Some("gliner-multi".into()), versions, pass_rate: s.pass_rate, examples: s.examples as i64, why: s.why, ..Default::default() }),
            _ => run_pairs(m, &installed.llms, &sub, stop).map(|(model, s, tried)| {
                let s = s.unwrap_or_else(|| score_pairs(&[]));
                let why = match (&model, installed.llms.iter().find(|l| Some(&l.name) == model.as_ref())) {
                    (Some(_), Some(l)) => format!("{} {}", l.label, s.why),
                    _ => format!("no installed language model passed (best: {})", s.why),
                };
                PartResult { passed: model.is_some(), model, versions, pass_rate: s.pass_rate, examples: s.examples as i64, why, tried: Value::Array(tried), ..Default::default() }
            }),
        };
        let Some(r) = result else { return Ok(false) };
        save(pg, part, &r)?;
    }
    Ok(true)
}
