//! What the manager decides, as pure functions (packages/plan/src/ai/manager/decide.ts and the router,
//! packages/plan/src/ai/local/route.ts), with the same rules and the same words:
//! - which gate the router reads on this Mac: the shipped gate, overlaid with this Mac's own measurements and the
//!   features a bigger model took over;
//! - which model a feature runs on (routeAi);
//! - whether a gated candidate may switch, and what changes per feature;
//! - rollbacks, the 7-day retention, the disk guard and per-feature overrides.

use std::collections::BTreeMap;

use crate::models::catalog::{tier_rank, tier_words, FeatureGate, GateResults, ModelResult};

use super::types::{Candidate, FeatureSwitch, ManagerState, Rollback, Superseded};

/// Scores are rounded to 3 places by the gate; within this they are equal.
const EPS: f64 = 0.005;
pub const ROLLBACK_DAYS: i64 = 7;
pub const MIN_FREE_BYTES: u64 = 10_000_000_000;
pub const AUTO_ROLLBACK_ERRORS: u32 = 3;
const DAY_MS: i64 = 86_400_000;

/// JavaScript's `n.toFixed(d)`: the exact value rounded half away from zero (Rust's own formatting rounds half to even).
pub fn to_fixed(n: f64, d: usize) -> String {
    if !n.is_finite() {
        return n.to_string();
    }
    let exact = format!("{:.40}", n.abs());
    let (int, frac) = exact.split_once('.').unwrap_or((&exact, ""));
    let mut digits: Vec<u8> = int.bytes().chain(frac.bytes().take(d)).map(|b| b - b'0').collect();
    let next = frac.as_bytes().get(d).map_or(0, |b| b - b'0');
    if next >= 5 {
        let mut i = digits.len();
        loop {
            if i == 0 {
                digits.insert(0, 1);
                break;
            }
            i -= 1;
            if digits[i] == 9 {
                digits[i] = 0;
            } else {
                digits[i] += 1;
                break;
            }
        }
    }
    let split = digits.len() - d;
    let s: String = digits.iter().map(|x| (x + b'0') as char).collect();
    let body = if d == 0 { s } else { format!("{}.{}", &s[..split], &s[split..]) };
    // As JavaScript: (-0.004).toFixed(2) is "-0.00".
    if n < 0.0 { format!("-{body}") } else { body }
}

fn fmt(n: f64) -> String {
    to_fixed(n, 2)
}

/// "1.3 GB" (decimal gigabytes, one place).
pub fn gb(b: u64) -> String {
    format!("{} GB", to_fixed(b as f64 / 1e9, 1))
}

/// A number as JavaScript writes it in text (`${0.05}` is "0.05", `${2}` is "2").
pub fn js_text(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e15 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

/// An approved model of a feature with its result.
#[derive(Clone, Debug, PartialEq)]
pub struct Pick {
    pub name: String,
    pub r: ModelResult,
}

fn by_size(a: &Pick, b: &Pick) -> std::cmp::Ordering {
    a.r.bytes.cmp(&b.r.bytes).then(a.r.active_params.partial_cmp(&b.r.active_params).unwrap_or(std::cmp::Ordering::Equal))
}

/// The approved models for a feature, smallest first.
pub fn approved_models(gate: Option<&FeatureGate>) -> Vec<Pick> {
    let mut v: Vec<Pick> = gate.map(|g| g.models.iter().filter(|(_, m)| m.approved).map(|(n, m)| Pick { name: n.clone(), r: m.clone() }).collect()).unwrap_or_default();
    v.sort_by(by_size);
    v
}

/// The model a mode prefers among approved candidates (smallest first).
pub fn preferred(candidates: &[Pick], mode: &str, gain: f64) -> Option<Pick> {
    let first = candidates.first()?;
    match mode {
        "faster" => {
            let mut v = candidates.to_vec();
            v.sort_by(|a, b| a.r.total_ms.partial_cmp(&b.r.total_ms).unwrap_or(std::cmp::Ordering::Equal).then(by_size(a, b)));
            v.into_iter().next()
        }
        "quality" => {
            let mut pick = first;
            for c in &candidates[1..] {
                if c.r.score >= pick.r.score + gain {
                    pick = c;
                }
            }
            Some(pick.clone())
        }
        _ => Some(first.clone()),
    }
}

/// The smallest memory tier any approved model of the feature needs, and that model.
pub fn feature_need(gate: Option<&FeatureGate>) -> Option<(String, String)> {
    let mut v = approved_models(gate);
    v.sort_by(|a, b| tier_rank(&a.r.tier).cmp(&tier_rank(&b.r.tier)).then(by_size(a, b)));
    v.into_iter().next().map(|c| (c.r.tier, c.name))
}

/// The router's answer for one feature (route.ts Route).
#[derive(Clone, Debug, PartialEq)]
pub enum Route {
    Local { model: String, why: String },
    Cloud { reason: &'static str, detail: String, need_tier: Option<String> },
}

impl Route {
    pub fn local_model(&self) -> Option<&str> {
        match self {
            Route::Local { model, .. } => Some(model),
            Route::Cloud { .. } => None,
        }
    }
    /// The line the views show: why it runs here, or why not.
    pub fn why(&self) -> &str {
        match self {
            Route::Local { why, .. } => why,
            Route::Cloud { detail, .. } => detail,
        }
    }
}

pub struct Runtime<'a> {
    pub tier: &'a str,
    pub paused: Option<&'a str>,
    pub installed: &'a [String],
    pub loaded: Option<&'a str>,
}

/// routeAi, without a hand-off to another Mac (not built yet: `handoff` is never offered).
pub fn route_ai(feature: &str, mode: &str, runtime: &Runtime, gate: &GateResults, over: Option<&str>) -> Route {
    let fr = |r: &str| crate::models::catalog::catalog().fallback_reasons.get(r).cloned().unwrap_or_default();
    let gain = gate.bar.meaningful_gain;
    let fg = gate.features.get(feature);
    let approved = approved_models(fg);
    if approved.is_empty() {
        return Route::Cloud { reason: "not_approved", detail: fr("not_approved"), need_tier: None };
    }
    let fits: Vec<Pick> = approved.into_iter().filter(|m| tier_rank(&m.r.tier) <= tier_rank(runtime.tier)).collect();
    if fits.is_empty() {
        let (tier, model) = feature_need(fg).unwrap_or_default();
        return Route::Cloud {
            reason: "no_capable_model",
            detail: format!("Needs a Mac with {} or more ({model}); this one is {}, and handing work to another Mac isn't built yet", tier_words(&tier), tier_words(runtime.tier)),
            need_tier: Some(tier),
        };
    }
    if let Some(p) = runtime.paused {
        return Route::Cloud { reason: "paused", detail: p.to_string(), need_tier: None };
    }
    let usable: Vec<Pick> = fits.iter().filter(|m| runtime.installed.contains(&m.name)).cloned().collect();
    if usable.is_empty() {
        let want = preferred(&fits, mode, gain).expect("fits isn't empty");
        return Route::Cloud { reason: "not_installed", detail: format!("{} isn't downloaded on this Mac (Admin › Local AI models)", want.name), need_tier: None };
    }
    if let Some(chosen) = over.and_then(|o| usable.iter().find(|m| m.name == o)) {
        return Route::Local { model: chosen.name.clone(), why: format!("{}: chosen by an Admin for this feature (score {})", chosen.name, fmt(chosen.r.score)) };
    }
    let pick = preferred(&usable, mode, gain).expect("usable isn't empty");
    if let Some(loaded) = runtime.loaded.and_then(|l| usable.iter().find(|m| m.name == l)) {
        if loaded.name != pick.name && (mode != "quality" || loaded.r.score >= pick.r.score - gain) {
            return Route::Local { model: loaded.name.clone(), why: format!("{} is already loaded and passed for this feature, so no second model is loaded", loaded.name) };
        }
    }
    let why = if mode == "faster" {
        format!("{}: the quickest model that passed ({} ms)", pick.name, pick.r.total_ms.round() as i64)
    } else if mode == "quality" && pick.name != usable[0].name {
        format!("{}: scored {} against {} for the smaller {}", pick.name, fmt(pick.r.score), fmt(usable[0].r.score), usable[0].name)
    } else {
        format!("{}: the smallest model that passed (score {})", pick.name, fmt(pick.r.score))
    };
    Route::Local { model: pick.name, why }
}

/// The gate the router reads on this Mac: `base`, with this Mac's measurements for each model's active version
/// (`active`: name → versionKey) replacing the shipped ones, and superseded models skipped where a bigger one took over.
pub fn merge_gate(base: &GateResults, state: &ManagerState, active: &BTreeMap<String, String>) -> GateResults {
    let mut out = base.clone();
    for (name, key) in active {
        let Some(m) = state.measured.get(key) else { continue };
        for (f, r) in &m.features {
            out.features.entry(f.clone()).or_insert_with(|| FeatureGate { baseline: "fixture".into(), baseline_score: 1.0, models: BTreeMap::new() }).models.insert(name.clone(), r.clone());
        }
    }
    for (f, list) in &state.superseded {
        for s in list {
            if let Some(r) = out.features.get_mut(f).and_then(|g| g.models.get_mut(&s.model)) {
                if r.approved {
                    r.approved = false;
                    r.why = format!("{} was replaced here by {}, which scored at least {} better", s.model, s.by, js_text(base.bar.meaningful_gain));
                }
            }
        }
    }
    out
}

/// The model a feature runs on under `mode` on a Mac of `tier` (installed or not); None when none passed.
pub fn pick_for(gate: &GateResults, feature: &str, tier: &str, mode: &str) -> Option<Pick> {
    let fits: Vec<Pick> = approved_models(gate.features.get(feature)).into_iter().filter(|m| tier_rank(&m.r.tier) <= tier_rank(tier)).collect();
    preferred(&fits, mode, gate.bar.meaningful_gain)
}

#[derive(Clone, Debug, PartialEq)]
pub struct SwitchPlan {
    pub ok: bool,
    pub why: String,
    pub changes: Vec<FeatureSwitch>,
    pub supersede: Vec<Superseded>,
    pub results: BTreeMap<String, ModelResult>,
}

/// Whether a gated candidate may switch on this Mac, and what changes (planSwitch).
pub fn plan_switch(c: &Candidate, results: &BTreeMap<String, ModelResult>, gate: &GateResults, tier: &str, mode: &str, gated: &[String]) -> SwitchPlan {
    let gain = gate.bar.meaningful_gain;
    let no = |why: String| SwitchPlan { ok: false, why, changes: vec![], supersede: vec![], results: results.clone() };
    if tier_rank(&c.min_tier) > tier_rank(tier) {
        return no(format!("Needs a Mac with {} or more", tier_words(&c.min_tier)));
    }
    if c.kind == "update" {
        let relevant: Vec<(&String, &FeatureGate)> = gate.features.iter().filter(|(_, g)| g.models.contains_key(&c.name)).collect();
        let unchecked: Vec<&str> = relevant.iter().filter(|(f, g)| g.models[&c.name].approved && !gated.contains(f)).map(|(f, _)| f.as_str()).collect();
        if !unchecked.is_empty() {
            return no(format!("No check runs on a Mac for {}, which use it; it stays on its pinned version", unchecked.join(", ")));
        }
        let mut worse: Vec<String> = vec![];
        let mut changes = vec![];
        let (mut gains, mut counted, mut cur_bytes) = (0.0f64, 0u32, 0u64);
        for (f, g) in &relevant {
            let cur = &g.models[&c.name];
            cur_bytes = cur_bytes.max(cur.bytes);
            let Some(nw) = results.get(*f) else { continue };
            if cur.approved && !nw.approved {
                worse.push(format!("{f} failed ({})", nw.why));
            } else if cur.approved && (nw.score < cur.score - EPS || nw.pass_rate < cur.pass_rate - EPS) {
                worse.push(format!("{f} scored {} against {}", fmt(nw.score), fmt(cur.score)));
            }
            if cur.approved {
                gains += nw.score - cur.score;
                counted += 1;
            }
            if nw.approved {
                changes.push(FeatureSwitch { feature: (*f).clone(), from: Some(c.name.clone()), to: c.name.clone(), from_score: Some(cur.score), to_score: nw.score, from_bytes: Some(cur.bytes), to_bytes: c.bytes });
            }
        }
        if !worse.is_empty() {
            return no(format!("Not as good as the current version: {}", worse.iter().take(3).cloned().collect::<Vec<_>>().join("; ")));
        }
        let avg = if counted > 0 { gains / counted as f64 } else { 0.0 };
        if cur_bytes > 0 && c.bytes > cur_bytes && (counted == 0 || avg < gain - EPS) {
            return no(format!("It's bigger ({} against {}) and scores {} better on average (needs {})", gb(c.bytes), gb(cur_bytes), if counted > 0 { fmt(avg) } else { "no".into() }, js_text(gain)));
        }
        if results.is_empty() {
            return no("No feature could be checked".into());
        }
        let tail = if counted > 0 { format!(" (average change {}{})", if avg >= 0.0 { "+" } else { "" }, fmt(avg)) } else { String::new() };
        return SwitchPlan { ok: true, why: format!("Passed every feature at least as well as the current version{tail}"), changes, supersede: vec![], results: results.clone() };
    }
    // A new model: per feature, it takes over only where it scores at least as well as the current pick, and a bigger
    // one only with the meaningful gain.
    let mut changes = vec![];
    let mut supersede = vec![];
    let mut kept = BTreeMap::new();
    for (f, nw) in results {
        kept.insert(f.clone(), nw.clone());
        if !nw.approved {
            continue;
        }
        let Some(cur) = pick_for(gate, f, tier, mode) else {
            changes.push(FeatureSwitch { feature: f.clone(), from: None, to: c.name.clone(), from_score: None, to_score: nw.score, from_bytes: None, to_bytes: c.bytes });
            continue;
        };
        if nw.score < cur.r.score - EPS {
            kept.insert(f.clone(), ModelResult { approved: false, why: format!("passed, but scored {} against {} for {}, so {} stays", fmt(nw.score), fmt(cur.r.score), cur.name, cur.name), ..nw.clone() });
            continue;
        }
        if c.bytes > cur.r.bytes {
            if nw.score < cur.r.score + gain - EPS {
                kept.insert(f.clone(), ModelResult { approved: false, why: format!("bigger than {} and only {} better (needs {}), so {} stays", cur.name, fmt(nw.score - cur.r.score), js_text(gain), cur.name), ..nw.clone() });
                continue;
            }
            supersede.push(Superseded { feature: f.clone(), model: cur.name.clone() });
        }
        changes.push(FeatureSwitch { feature: f.clone(), from: Some(cur.name.clone()), to: c.name.clone(), from_score: Some(cur.r.score), to_score: nw.score, from_bytes: Some(cur.r.bytes), to_bytes: c.bytes });
    }
    if changes.is_empty() {
        return SwitchPlan { ok: false, why: "Passed no feature at least as well as its current model".into(), changes, supersede, results: kept };
    }
    let why = format!("Takes over {}", changes.iter().map(|x| x.feature.as_str()).collect::<Vec<_>>().join(", "));
    SwitchPlan { ok: true, why, changes, supersede, results: kept }
}

/// When the previous version can go: the new one ran cleanly (no local error) for 7 days.
pub fn retention_over(rb: &Rollback, now_ms: i64) -> bool {
    let since = super::iso::parse(rb.last_error_at.as_deref().unwrap_or(&rb.at)).unwrap_or(0);
    now_ms - since >= ROLLBACK_DAYS * DAY_MS
}

/// Errors right after a switch put the previous version back on their own.
pub fn auto_rollback_due(rb: &Rollback, now_ms: i64) -> bool {
    rb.errors >= AUTO_ROLLBACK_ERRORS && now_ms - super::iso::parse(&rb.at).unwrap_or(0) < ROLLBACK_DAYS * DAY_MS
}

/// The disk guard: a download may not leave less than 10 GB free. Err holds the words to show.
pub fn disk_allows(free: Option<u64>, need: u64, min_free: u64) -> Result<(), String> {
    let Some(free) = free else { return Ok(()) };
    if free >= need && free - need >= min_free {
        return Ok(());
    }
    let left = free.saturating_sub(need);
    Err(format!("It needs {} and would leave {} free; climbOS keeps at least {} free. Remove a model or free some space.", gb(need), gb(left), gb(min_free)))
}

/// Checks an Admin's per-feature model: Ok(warning) when it may be used.
pub fn check_override(feature: &str, model: &str, gate: &GateResults, tier: &str) -> Result<Option<String>, String> {
    let Some(g) = gate.features.get(feature) else { return Err("No such feature.".into()) };
    let Some(r) = g.models.get(model) else { return Err(format!("{model} hasn't been through this feature's quality check.")) };
    if !r.approved {
        return Err(format!("{model} didn't pass this feature's quality check ({}).", r.why));
    }
    let balanced = pick_for(gate, feature, "32gb", "balanced");
    let mut warnings = vec![];
    if let Some(b) = balanced.filter(|b| r.bytes > b.r.bytes) {
        let d = r.score - b.r.score;
        warnings.push(format!("{model} is bigger than Balanced's {} ({} against {}): more memory and slower for {}{} score", b.name, gb(r.bytes), gb(b.r.bytes), if d >= 0.0 { "+" } else { "" }, fmt(d)));
    }
    if tier_rank(&r.tier) > tier_rank(tier) {
        warnings.push(format!("This Mac can't load it (needs {}); here the mode's choice runs instead", tier_words(&r.tier)));
    }
    Ok(if warnings.is_empty() { None } else { Some(warnings.join(". ")) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::catalog::GateBar;

    pub fn result(tier: &str, bytes: u64, score: f64, approved: bool, total_ms: f64) -> ModelResult {
        ModelResult { tier: tier.into(), bytes, params: 1.0, active_params: 1.0, examples: 10, pass_rate: if approved { 1.0 } else { 0.5 }, score, first_token_ms: 100.0, total_ms, tokens_per_second: 30.0, memory_mb: 1000.0, approved, why: if approved { "passed".into() } else { "failed".into() } }
    }

    pub fn gate(models: &[(&str, ModelResult)]) -> GateResults {
        let mut features = BTreeMap::new();
        features.insert("plan_explain".to_string(), FeatureGate { baseline: "fixture".into(), baseline_score: 1.0, models: models.iter().map(|(n, r)| (n.to_string(), r.clone())).collect() });
        GateResults { generated_at: None, machine: None, bar: GateBar { pass_rate: 0.9, score: 0.8, meaningful_gain: 0.05 }, features }
    }

    #[test]
    fn to_fixed_rounds_as_javascript_does() {
        assert_eq!(to_fixed(0.125, 2), "0.13");
        assert_eq!(to_fixed(0.835, 2), "0.83"); // 0.835 is 0.83499… as a double
        assert_eq!(to_fixed(1.0, 2), "1.00");
        assert_eq!(to_fixed(-0.004, 2), "-0.00");
        assert_eq!(to_fixed(-0.05, 2), "-0.05");
        assert_eq!(to_fixed(9.996, 2), "10.00");
        assert_eq!(gb(1_280_835_840), "1.3 GB");
        assert_eq!(js_text(0.05), "0.05");
    }

    #[test]
    fn the_router_picks_by_mode_tier_download_and_override() {
        let g = gate(&[("small", result("8gb", 1_000, 0.82, true, 900.0)), ("mid", result("16gb", 2_000, 0.9, true, 700.0)), ("big", result("24gb", 4_000, 0.92, true, 2000.0)), ("bad", result("8gb", 500, 0.4, false, 100.0))]);
        let all: Vec<String> = ["small", "mid", "big"].iter().map(|s| s.to_string()).collect();
        let rt = |tier| Runtime { tier, paused: None, installed: &all, loaded: None };
        assert_eq!(route_ai("plan_explain", "balanced", &rt("32gb"), &g, None).local_model(), Some("small"));
        assert_eq!(route_ai("plan_explain", "faster", &rt("32gb"), &g, None).local_model(), Some("mid"));
        // Quality moves up only for a meaningful gain: mid (+0.08) yes, big (+0.02 over mid) no.
        let q = route_ai("plan_explain", "quality", &rt("32gb"), &g, None);
        assert_eq!(q, Route::Local { model: "mid".into(), why: "mid: scored 0.90 against 0.82 for the smaller small".into() });
        assert_eq!(route_ai("plan_explain", "balanced", &rt("32gb"), &g, Some("big")).why(), "big: chosen by an Admin for this feature (score 0.92)");
        assert_eq!(route_ai("plan_explain", "balanced", &rt("32gb"), &g, None).why(), "small: the smallest model that passed (score 0.82)");
        let none: Vec<String> = vec![];
        assert_eq!(route_ai("plan_explain", "balanced", &Runtime { tier: "8gb", paused: None, installed: &none, loaded: None }, &g, None).why(), "small isn't downloaded on this Mac (Admin › Local AI models)");
        assert_eq!(route_ai("plan_explain", "balanced", &Runtime { tier: "8gb", paused: Some("On battery"), installed: &all, loaded: None }, &g, None).why(), "On battery");
        let only_big = gate(&[("big", result("24gb", 4_000, 0.92, true, 2000.0))]);
        assert_eq!(route_ai("plan_explain", "balanced", &rt("16gb"), &only_big, None).why(), "Needs a Mac with 24 GB or more (big); this one is 16 GB, and handing work to another Mac isn't built yet");
        assert!(matches!(route_ai("nope", "balanced", &rt("32gb"), &g, None), Route::Cloud { reason: "not_approved", .. }));
        // A loaded model that passed is reused rather than loading a second one.
        let loaded = Runtime { tier: "32gb", paused: None, installed: &all, loaded: Some("mid") };
        assert_eq!(route_ai("plan_explain", "balanced", &loaded, &g, None).local_model(), Some("mid"));
    }

    fn candidate(kind: &str, name: &str, bytes: u64) -> Candidate {
        Candidate {
            key: format!("{name}@x"),
            kind: kind.into(),
            name: name.into(),
            label: name.into(),
            role: "llm".into(),
            family: "Qwen".into(),
            repo: "r".into(),
            licence: "apache-2.0".into(),
            pin: super::super::types::Pin { name: name.into(), revision: "x".into(), files: vec![], origin: kind.into(), recorded_at: String::new() },
            bytes,
            params: 1.0,
            active_params: 1.0,
            min_tier: "8gb".into(),
            status: "checking".into(),
            why: String::new(),
            found_at: String::new(),
            updated_at: String::new(),
            received: None,
            retries: None,
            gate: None,
            plan: None,
            needs_approval: None,
        }
    }

    #[test]
    fn an_update_switches_only_when_at_least_as_good() {
        let g = gate(&[("small", result("8gb", 1_000, 0.82, true, 900.0))]);
        let gated = vec!["plan_explain".to_string()];
        let better: BTreeMap<_, _> = [("plan_explain".to_string(), result("8gb", 1_000, 0.85, true, 800.0))].into();
        let p = plan_switch(&candidate("update", "small", 1_000), &better, &g, "16gb", "balanced", &gated);
        assert!(p.ok);
        assert_eq!(p.why, "Passed every feature at least as well as the current version (average change +0.03)");
        let worse: BTreeMap<_, _> = [("plan_explain".to_string(), result("8gb", 1_000, 0.7, true, 800.0))].into();
        assert_eq!(plan_switch(&candidate("update", "small", 1_000), &worse, &g, "16gb", "balanced", &gated).why, "Not as good as the current version: plan_explain scored 0.70 against 0.82");
        assert_eq!(plan_switch(&candidate("update", "small", 2_000_000_000), &better, &g, "16gb", "balanced", &gated).why, "It's bigger (2.0 GB against 0.0 GB) and scores 0.03 better on average (needs 0.05)");
        assert_eq!(plan_switch(&candidate("update", "small", 1_000), &better, &g, "16gb", "balanced", &[]).why, "No check runs on a Mac for plan_explain, which use it; it stays on its pinned version");
    }

    #[test]
    fn a_new_model_takes_over_only_with_a_meaningful_gain_when_bigger() {
        let g = gate(&[("small", result("8gb", 1_000, 0.82, true, 900.0))]);
        let slight: BTreeMap<_, _> = [("plan_explain".to_string(), result("8gb", 2_000, 0.84, true, 800.0))].into();
        let p = plan_switch(&candidate("new_model", "new", 2_000), &slight, &g, "16gb", "balanced", &[]);
        assert!(!p.ok);
        assert_eq!(p.results["plan_explain"].why, "bigger than small and only 0.02 better (needs 0.05), so small stays");
        let clear: BTreeMap<_, _> = [("plan_explain".to_string(), result("8gb", 2_000, 0.9, true, 800.0))].into();
        let p = plan_switch(&candidate("new_model", "new", 2_000), &clear, &g, "16gb", "balanced", &[]);
        assert!(p.ok);
        assert_eq!(p.why, "Takes over plan_explain");
        assert_eq!(p.supersede, vec![Superseded { feature: "plan_explain".into(), model: "small".into() }]);
    }

    #[test]
    fn the_merged_gate_uses_this_macs_measurements_and_skips_superseded_models() {
        let g = gate(&[("small", result("8gb", 1_000, 0.82, true, 900.0))]);
        let mut s = ManagerState::default();
        s.measured.insert("new@1".into(), super::super::types::Measured { at: "t".into(), features: [("plan_explain".to_string(), result("8gb", 2_000, 0.95, true, 800.0))].into() });
        s.superseded.insert("plan_explain".into(), vec![super::super::types::SupersededBy { model: "small".into(), by: "new".into(), at: "t".into() }]);
        let m = merge_gate(&g, &s, &[("new".to_string(), "new@1".to_string())].into());
        let f = &m.features["plan_explain"];
        assert!(f.models["new"].approved);
        assert!(!f.models["small"].approved);
        assert_eq!(f.models["small"].why, "small was replaced here by new, which scored at least 0.05 better");
        assert_eq!(pick_for(&m, "plan_explain", "8gb", "balanced").unwrap().name, "new");
    }

    #[test]
    fn rollbacks_disk_and_overrides() {
        let rb = Rollback { switch_id: "s".into(), model: "m".into(), at: "2026-12-01T00:00:00.000Z".into(), previous: None, previous_measured: None, superseded: vec![], errors: 3, last_error_at: None };
        let t0 = super::super::iso::parse("2026-12-01T00:00:00.000Z").unwrap();
        assert!(auto_rollback_due(&rb, t0 + DAY_MS));
        assert!(!auto_rollback_due(&rb, t0 + 8 * DAY_MS));
        assert!(retention_over(&rb, t0 + 7 * DAY_MS));
        assert!(!retention_over(&rb, t0 + 6 * DAY_MS));
        assert!(disk_allows(None, 5, MIN_FREE_BYTES).is_ok());
        assert_eq!(disk_allows(Some(12_000_000_000), 4_000_000_000, MIN_FREE_BYTES).unwrap_err(), "It needs 4.0 GB and would leave 8.0 GB free; climbOS keeps at least 10.0 GB free. Remove a model or free some space.");
        let g = gate(&[("small", result("8gb", 1_000_000_000, 0.82, true, 900.0)), ("big", result("24gb", 4_000_000_000, 0.9, true, 900.0)), ("bad", result("8gb", 1, 0.1, false, 1.0))]);
        assert_eq!(check_override("plan_explain", "big", &g, "16gb").unwrap().unwrap(), "big is bigger than Balanced's small (4.0 GB against 1.0 GB): more memory and slower for +0.08 score. This Mac can't load it (needs 24 GB); here the mode's choice runs instead");
        assert_eq!(check_override("plan_explain", "bad", &g, "16gb").unwrap_err(), "bad didn't pass this feature's quality check (failed).");
        assert_eq!(check_override("nope", "bad", &g, "16gb").unwrap_err(), "No such feature.");
    }
}
