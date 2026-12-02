//! The four explainable company scores (packages/leads/src/intel/scores.ts): fit, intent, signal and opportunity,
//! plus timing, the intent band and trend, each with its explanation. Nothing is invented: a score without evidence
//! is null.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::fit::LeadScore;
use super::words::{age_days, band_of, clamp01, default_strength, freshness_label, is_signal_kind, is_verification, profile_for, signal_freshness, trend_of, verification_confidence, weight_for, Bands, Profiles, Weights};
use super::{cmp16, cut, jn, jn_opt, round, round3};
use crate::js_re;
use crate::tasks::js;

pub const PARTS: [&str; 4] = ["fit", "intent", "signal", "timing"];

pub fn part_label(p: &str) -> &'static str {
    match p {
        "fit" => "Fit",
        "intent" => "Intent",
        "signal" => "Signal",
        "timing" => "Timing",
        _ => "Opportunity",
    }
}

pub type ScoreWeights = [f64; 4];
pub const DEFAULT_SCORE_WEIGHTS: ScoreWeights = [30.0, 30.0, 25.0, 15.0];

/// Saved weights when they are four numbers adding up to 100, else the defaults.
pub fn clean_score_weights(raw: &Value) -> ScoreWeights {
    let mut out = DEFAULT_SCORE_WEIGHTS;
    let mut any = false;
    if let Some(o) = raw.as_object() {
        for (i, k) in PARTS.iter().enumerate() {
            let v = match o.get(*k) {
                Some(Value::String(_)) => Some(js::number(o.get(*k))),
                Some(Value::Number(n)) => n.as_f64(),
                _ => None,
            };
            if let Some(v) = v.filter(|v| v.is_finite() && *v >= 0.0 && *v <= 100.0) {
                out[i] = round(v);
                any = true;
            }
        }
    }
    if any && out.iter().sum::<f64>() == 100.0 {
        out
    } else {
        DEFAULT_SCORE_WEIGHTS
    }
}

#[derive(Debug, Clone)]
pub struct Evidence {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub reason: Option<String>,
    pub strength: Option<f64>,
    pub confidence: Option<f64>,
    pub relevance: Option<f64>,
    pub verification: String,
    pub status: String,
    pub event_at: Option<String>,
    pub detected_at: String,
    pub source_url: Option<String>,
    pub topic_id: Option<String>,
    pub fresh_until: Option<String>,
}

impl Evidence {
    /// From a company_signals row (snake case) or a fixture (camel case).
    pub fn from_json(v: &Value) -> Evidence {
        let s = |a: &str, b: &str| super::text_of(if v.get(a).is_some() { &v[a] } else { &v[b] });
        let n = |a: &str| v.get(a).filter(|x| !x.is_null()).map(|x| js::number(Some(x)));
        Evidence {
            id: s("id", "id").unwrap_or_default(),
            kind: s("kind", "kind").unwrap_or_default(),
            title: s("title", "title").unwrap_or_default(),
            reason: s("reason", "reason"),
            strength: n("strength"),
            confidence: n("confidence"),
            relevance: n("relevance"),
            verification: s("verification", "verification").unwrap_or_default(),
            status: s("status", "status").unwrap_or_default(),
            event_at: s("eventAt", "event_at"),
            detected_at: s("detectedAt", "detected_at").unwrap_or_default(),
            source_url: s("sourceUrl", "source_url"),
            topic_id: s("topicId", "topic_id"),
            fresh_until: s("freshUntil", "fresh_until"),
        }
    }
}

pub struct Settings {
    pub weights: ScoreWeights,
    pub profiles: Profiles,
    pub bands: Bands,
    pub manual: Weights,
    pub learned: Weights,
}

#[derive(Clone)]
struct Valued<'a> {
    e: &'a Evidence,
    at: String,
    eff: f64,
    decay: f64,
    conf: f64,
    value: f64,
    dupes: usize,
}

fn text_of(e: &Evidence) -> String {
    let r = e.reason.as_deref().map(super::trim).unwrap_or("");
    super::trim(if r.is_empty() { &e.title } else { r }).to_string()
}

fn norm_url(u: Option<&str>) -> String {
    let Some(u) = u.filter(|u| !u.is_empty()) else { return String::new() };
    let s = u.to_lowercase();
    let s = js_re!(r"^[a-z]+://").replace(&s, "");
    let s = js_re!(r"^www\.").replace(&s, "");
    let s = js_re!(r"[?#][^\n\r\x{2028}\x{2029}]*$").replace(&s, "");
    js_re!(r"/+$").replace(&s, "").into_owned()
}

fn value<'a>(e: &'a Evidence, s: &Settings, now: f64) -> Valued<'a> {
    let known = is_signal_kind(&e.kind);
    let base = if known { default_strength(&e.kind).unwrap_or(0.5) } else { 0.5 };
    let weight = if known { weight_for(&e.kind, &s.manual, &s.learned) } else { base };
    let raw = match e.strength {
        Some(x) if x.is_finite() => clamp01(x),
        _ => base,
    };
    let eff = clamp01(raw * weight / base);
    let at = e.event_at.clone().unwrap_or_else(|| e.detected_at.clone());
    let decay = signal_freshness(Some(&at), now, &profile_for(&e.kind, &s.profiles), e.fresh_until.as_deref());
    let conf = e.confidence.unwrap_or_else(|| if is_verification(&e.verification) { verification_confidence(&e.verification) } else { 0.3 });
    Valued { e, at, eff, decay, conf, value: round3(eff * decay * (0.5 + 0.5 * conf)), dupes: 0 }
}

/// One per event: the same kind and link, or the same kind and words, counts once, at its strongest.
fn collapse_duplicates<'a>(items: Vec<Valued<'a>>) -> Vec<Valued<'a>> {
    let mut groups: Vec<Valued> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for v in items {
        let url = norm_url(v.e.source_url.as_deref());
        let mut keys = Vec::new();
        if !url.is_empty() {
            keys.push(format!("u\0{}\0{url}", v.e.kind));
        }
        keys.push(format!("t\0{}\0{}", v.e.kind, text_of(v.e).to_lowercase()));
        match keys.iter().find_map(|k| index.get(k).copied()) {
            None => {
                groups.push(v);
                for k in keys {
                    index.insert(k, groups.len() - 1);
                }
            }
            Some(at) => {
                let g = &groups[at];
                let dupes = g.dupes + 1;
                groups[at] = if v.value > g.value { Valued { dupes, ..v } } else { Valued { dupes, ..g.clone() } };
                for k in keys {
                    index.insert(k, at);
                }
            }
        }
    }
    groups
}

/// Evidence pointing both ways (scores.ts NEGATIVE): closure, layoffs, a hiring freeze, insolvency…
pub fn negative(text: &str) -> bool {
    // The TypeScript's "closing(?!\s+dates?\b)": a closing date isn't a closure.
    let main = js_re!(
        r"\b(clos(ed|ure|ures)|layoffs?|laid off|redundanc\w*|hiring freeze|freez(e|es|ing) (hiring|recruitment)|shut(s|ting)? down|dissolv\w*|liquidat\w*|(enter(s|ed|ing)?|went into|gone into|placed into|placed in|into|in) administration|administrators? (appointed|called in)|insolven\w*|bankrupt\w*|cancell?ed|withdr[ae]w\w*|no open roles|removed|stopped)\b",
        i
    );
    if main.is_match(text) {
        return true;
    }
    let closing = js_re!(r"\bclosing\b", i);
    let date = js_re!(r"^\s+dates?\b", i);
    closing.find_iter(text).any(|m| !date.is_match(&text[m.end()..]))
}

const POSITIVE_KINDS: [&str; 5] = ["funding", "expansion", "hiring", "launch", "budget"];

fn contradictions(items: &[Valued]) -> Option<(String, String, String)> {
    let neg: Vec<usize> = (0..items.len()).filter(|i| negative(&text_of(items[*i].e)) || (items[*i].e.kind == "hiring" && items[*i].e.strength == Some(0.0))).collect();
    let pos: Vec<usize> = (0..items.len()).filter(|i| POSITIVE_KINDS.contains(&items[*i].e.kind.as_str()) && !neg.contains(i) && items[*i].decay >= 0.2).collect();
    let (p, n) = (pos.first()?, neg.first()?);
    Some((items[*p].e.id.clone(), items[*n].e.id.clone(), format!("\"{}\" against \"{}\"", text_of(items[*p].e), text_of(items[*n].e))))
}

fn reliability(items: &[&Valued]) -> Value {
    let mut r: [usize; 5] = [0; 5];
    let names = ["verified", "reported", "estimated", "inferred", "unverified"];
    for v in items {
        let i = names.iter().position(|n| *n == v.e.verification).unwrap_or(4);
        r[i] += 1;
    }
    let n = items.len();
    let label = if n == 0 {
        "No evidence".to_string()
    } else if r[0] == n {
        "All verified at the source".to_string()
    } else {
        format!(
            "{} of {n} verified at the source{}{}",
            r[0],
            if r[3] > 0 { format!(", {} inferred by a model", r[3]) } else { String::new() },
            if r[4] > 0 { format!(", {} unverified", r[4]) } else { String::new() }
        )
    };
    json!({ "verified": r[0], "reported": r[1], "estimated": r[2], "inferred": r[3], "unverified": r[4], "label": label })
}

fn freshness(items: &[&Valued], now: f64) -> Value {
    let newest = items.iter().map(|v| v.at.clone()).max_by(|a, b| cmp16(a, b));
    let days = age_days(newest.as_deref(), now);
    json!({ "newest": newest, "days": days.map(|d| jn(d.floor().max(0.0))), "label": freshness_label(days) })
}

fn weighted_confidence(items: &[&Valued]) -> Option<f64> {
    let total: f64 = items.iter().map(|v| v.value).sum();
    if total == 0.0 {
        return (!items.is_empty()).then(|| round3(items.iter().map(|v| v.conf).sum::<f64>() / items.len() as f64));
    }
    Some(round3(items.iter().map(|v| v.conf * v.value).sum::<f64>() / total))
}

pub fn confidence_label(c: Option<f64>) -> Value {
    match c {
        None => Value::Null,
        Some(c) if c >= 0.75 => json!("High"),
        Some(c) if c >= 0.5 => json!("Medium"),
        Some(_) => json!("Low"),
    }
}

fn pct(n: f64) -> f64 {
    round(n * 100.0)
}

/// An explanation with nothing in it.
fn empty(score: Option<f64>, missing: Vec<String>, calculation: String) -> Value {
    json!({
        "score": jn_opt(score),
        "factors": [],
        "positives": [],
        "negatives": [],
        "missing": missing,
        "reliability": reliability(&[]),
        "freshness": { "newest": null, "days": null, "label": "No dated evidence" },
        "confidence": null,
        "confidence_label": null,
        "calculation": calculation,
        "evidence_ids": [],
        "flags": [],
    })
}

/// intent/score.ts signalComponent: best + 0.35 second + 0.12 third, at most 1.
fn signal_component(values: &[f64]) -> f64 {
    let mut v: Vec<f64> = values.iter().copied().filter(|x| x.is_finite() && *x > 0.0).collect();
    v.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    if v.is_empty() {
        return 0.0;
    }
    clamp01(v[0] + v.get(1).copied().unwrap_or(0.0) * 0.35 + v.get(2).copied().unwrap_or(0.0) * 0.12)
}

const MAX_LISTED: usize = 8;

fn stacked(items: &[Valued], label: &str, now: f64, extra_missing: Vec<String>) -> Value {
    let mut top: Vec<&Valued> = items.iter().filter(|v| v.value > 0.0).collect();
    top.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal).then_with(|| js::locale_compare(&b.at, &a.at)));
    if top.is_empty() {
        return empty(None, extra_missing, format!("No {} evidence yet.", label.to_lowercase()));
    }
    let comp = signal_component(&top.iter().map(|v| v.value).collect::<Vec<_>>());
    let score = pct(comp);
    let used: Vec<&Valued> = top.iter().take(3).copied().collect();
    let factors: Vec<Value> = top
        .iter()
        .take(MAX_LISTED)
        .enumerate()
        .map(|(i, v)| {
            json!({
                "key": v.e.id,
                "label": cut(&text_of(v.e), 160),
                "points": jn(if i < 3 { round(v.value * [1.0, 0.35, 0.12][i] * 100.0) } else { 0.0 }),
                "max": 100,
                "detail": format!("strength {}%, {}% fresh, {}% confidence{}", pct(v.eff), pct(v.decay), pct(v.conf), if v.dupes > 0 { format!(", {} reports counted once", v.dupes + 1) } else { String::new() }),
            })
        })
        .collect();
    let conf = weighted_confidence(&used);
    let calc = used.iter().enumerate().map(|(i, v)| format!("{}{}", ["", "0.35 × ", "0.12 × "][i], pct(v.value))).collect::<Vec<_>>().join(" + ");
    json!({
        "score": jn(score),
        "factors": factors,
        "positives": used.iter().map(|v| text_of(v.e)).collect::<Vec<_>>(),
        "negatives": top.iter().filter(|v| v.decay <= 0.2).take(3).map(|v| format!("{} is old", text_of(v.e))).collect::<Vec<_>>(),
        "missing": extra_missing,
        "reliability": reliability(&top),
        "freshness": freshness(&top, now),
        "confidence": jn_opt(conf),
        "confidence_label": confidence_label(conf),
        "calculation": format!("{calc} = {score}{}", if comp >= 1.0 { " (capped at 100)" } else { "" }),
        "evidence_ids": top.iter().take(MAX_LISTED).map(|v| v.e.id.clone()).collect::<Vec<_>>(),
        "flags": [],
    })
}

/// The fit score's explanation, from scoreLead's reasons.
pub fn explain_fit(fit: Option<&LeadScore>) -> Value {
    let Some(fit) = fit else { return empty(None, vec!["Not scored yet: enrich the company or save your targets.".into()], "Not scored yet.".into()) };
    let missing: Vec<String> = fit.reasons.iter().filter(|r| r.missing).map(|r| js_re!(r"\.$").replace(&r.text, "").into_owned()).collect();
    let n = fit.reasons.len().max(1) as f64;
    let c = 1.0 - missing.len() as f64 / n;
    let sum: f64 = fit.reasons.iter().map(|r| r.points).sum();
    json!({
        "score": jn(fit.score),
        "factors": fit.reasons.iter().map(|r| json!({ "key": r.factor, "label": r.text, "points": jn(r.points), "max": jn(r.max) })).collect::<Vec<_>>(),
        "positives": fit.reasons.iter().filter(|r| r.max > 0.0 && r.points >= r.max).map(|r| r.text.clone()).collect::<Vec<_>>(),
        "negatives": fit.reasons.iter().filter(|r| !r.missing && r.points < r.max / 2.0).map(|r| r.text.clone()).collect::<Vec<_>>(),
        "missing": missing,
        "reliability": { "verified": 0, "reported": 0, "estimated": 0, "inferred": 0, "unverified": 0, "label": "From the company's stored details" },
        "freshness": { "newest": null, "days": null, "label": "As stored now" },
        "confidence": jn(round3(c)),
        "confidence_label": confidence_label(Some(c)),
        "calculation": format!("{} = {}{}", fit.reasons.iter().map(|r| super::fit::fmt_num(r.points)).collect::<Vec<_>>().join(" + "), super::fit::fmt_num(fit.score), if sum > 100.0 { " (capped at 100)" } else { "" }),
        "evidence_ids": [],
        "flags": [],
    })
}

fn trend_timing(t: &str) -> f64 {
    match t {
        "spike" => 15.0,
        "rising" => 10.0,
        "new" | "renewed" => 5.0,
        "falling" => -15.0,
        _ => 0.0,
    }
}

/// The scores for one company, as apply_company_scores() takes them (snake case), and the explanation.
pub struct CompanyScores {
    pub fit: Option<f64>,
    pub intent: Option<f64>,
    pub signal: Option<f64>,
    pub timing: Option<f64>,
    pub opportunity: Option<f64>,
    pub band: Option<&'static str>,
    pub trend: Option<&'static str>,
    pub confidence: Option<f64>,
    pub topic_ids: Vec<String>,
    pub evidence_at: Option<String>,
    pub explanation: Value,
}

impl CompanyScores {
    /// As scoreCompany returns it (camel case), for the parity fixture.
    pub fn to_json(&self) -> Value {
        json!({
            "fit": jn_opt(self.fit), "intent": jn_opt(self.intent), "signal": jn_opt(self.signal), "timing": jn_opt(self.timing), "opportunity": jn_opt(self.opportunity),
            "band": self.band, "trend": self.trend, "confidence": jn_opt(self.confidence), "topicIds": self.topic_ids, "evidenceAt": self.evidence_at, "explanation": self.explanation,
        })
    }
}

fn score_of(e: &Value) -> Option<f64> {
    e["score"].as_f64()
}

/// scores.ts scoreCompany.
pub fn score_company(fit: Option<&LeadScore>, evidence: &[Evidence], history: &[(String, Option<f64>, Option<f64>)], has_offers: bool, s: &Settings, now: f64) -> CompanyScores {
    let active: Vec<&Evidence> = evidence.iter().filter(|e| e.status == "active").collect();
    let valued = collapse_duplicates(active.iter().map(|e| value(e, s, now)).collect());
    let dupes: usize = valued.iter().map(|v| v.dupes).sum();
    let unmapped = active.iter().filter(|e| e.kind != "engagement" && e.relevance.is_none()).count();

    let signal_items: Vec<Valued> = valued.iter().filter(|v| v.e.kind != "engagement").cloned().collect();
    let signal = stacked(&signal_items, "Signal", now, if active.is_empty() { vec!["No buying signals yet.".into()] } else { vec![] });

    let intent_items: Vec<Valued> = valued
        .iter()
        .map(|v| {
            let rel = if v.e.kind == "engagement" { 1.0 } else { v.e.relevance.unwrap_or(0.0) };
            Valued { value: round3(v.value * rel), ..v.clone() }
        })
        .filter(|v| v.value > 0.0)
        .collect();
    let mut intent_missing = Vec::new();
    if !has_offers {
        intent_missing.push("Add your offers (Settings › Business profile) to measure intent in what you sell.".to_string());
    }
    if unmapped > 0 {
        intent_missing.push(format!("{unmapped} signal{} not yet matched to topics.", if unmapped == 1 { "" } else { "s" }));
    }
    let mut intent = stacked(&intent_items, "Intent", now, intent_missing);
    if score_of(&intent).is_some() {
        let c = format!("{} (each signal × its relevance to your offers)", intent["calculation"].as_str().unwrap_or(""));
        intent["calculation"] = json!(c);
    }

    let (intent_score, signal_score) = (score_of(&intent), score_of(&signal));
    let trend_basis = intent_score.or(signal_score);
    let hist: Vec<(String, Option<f64>)> = history.iter().map(|(d, i, sg)| (d.clone(), if intent_score.is_some() { *i } else { *sg })).collect();
    let trend = trend_of(&hist, trend_basis, now);
    let band = band_of(intent_score, &s.bands);

    let mut strong: Vec<&Valued> = valued.iter().filter(|v| v.eff >= 0.5).collect();
    strong.sort_by(|a, b| b.decay.partial_cmp(&a.decay).unwrap_or(std::cmp::Ordering::Equal));
    let timing = match strong.first() {
        None => empty(None, vec![if active.is_empty() { "No buying signals yet.".into() } else { "No strong signal to time an approach by.".into() }], "No strong evidence yet.".into()),
        Some(first) => {
            let base = pct(first.decay);
            let mv = trend.map(trend_timing).unwrap_or(0.0);
            let score = (base + mv).clamp(0.0, 100.0);
            let calc = format!(
                "{base}% fresh{} = {}",
                if mv != 0.0 { format!(" {} {} ({})", if mv > 0.0 { "+" } else { "−" }, mv.abs(), trend.unwrap_or("null")) } else { String::new() },
                super::fit::fmt_num(score)
            );
            let mut t = empty(Some(score), vec![], calc);
            let mut factors = vec![json!({ "key": "freshest", "label": format!("Freshest strong signal: {}", cut(&text_of(first.e), 140)), "points": jn(base), "max": 100 })];
            if mv != 0.0 {
                factors.push(json!({ "key": "trend", "label": format!("Trend: {}", trend.unwrap_or("null")), "points": jn(mv), "max": 15 }));
            }
            t["factors"] = json!(factors);
            t["positives"] = json!(if base >= 85.0 { vec![format!("{} is recent", text_of(first.e))] } else { vec![] });
            t["negatives"] = json!(if base <= 40.0 {
                vec!["The strongest evidence is over two months old".to_string()]
            } else if mv < 0.0 {
                vec!["Interest is falling".to_string()]
            } else {
                vec![]
            });
            t["freshness"] = freshness(&[*first], now);
            t["confidence"] = jn(round3(first.conf));
            t["confidence_label"] = confidence_label(Some(first.conf));
            t["evidence_ids"] = json!([first.e.id]);
            t
        }
    };

    let fit_e = explain_fit(fit);

    let opportunity = if active.is_empty() {
        empty(None, vec!["No buying signals yet: an opportunity needs evidence.".into()], "No evidence yet.".into())
    } else {
        let w = s.weights;
        let parts = [&fit_e, &intent, &signal, &timing];
        let raw: f64 = (0..4).map(|i| w[i] * score_of(parts[i]).unwrap_or(0.0) / 100.0).sum();
        let mut flags: Vec<String> = Vec::new();
        let mut mult = 1.0;
        let missing_fit = fit_e["missing"].as_array().map(Vec::len).unwrap_or(0);
        if missing_fit >= 3 {
            mult *= 0.9;
            flags.push(format!("Missing data ({missing_fit} fit factors unknown): × 0.9"));
        }
        let used: Vec<&Valued> = valued.iter().filter(|v| v.value > 0.0).collect();
        let conf = weighted_confidence(&used);
        if let Some(c) = conf.filter(|c| *c < 0.6) {
            mult *= 0.85;
            flags.push(format!("Low confidence in the evidence ({}%): × 0.85", pct(c)));
        }
        let contra = contradictions(&valued);
        if let Some((_, _, text)) = &contra {
            mult *= 0.85;
            flags.push(format!("Contradictory evidence: {text}: × 0.85"));
        }
        if dupes > 0 {
            flags.push(format!("{dupes} duplicate report{} counted once", if dupes == 1 { "" } else { "s" }));
        }
        let score = round(raw * mult).clamp(0.0, 100.0);
        let overall = conf.map(|c| round3(c * if contra.is_some() { 0.8 } else { 1.0 } * if missing_fit >= 3 { 0.9 } else { 1.0 }));
        let all_valued: Vec<&Valued> = valued.iter().collect();
        let mut missing: Vec<String> = (0..4).filter(|i| score_of(parts[*i]).is_none()).map(|i| format!("{} not available (counted as 0)", part_label(PARTS[i]))).collect();
        missing.extend(super::strings(&fit_e["missing"]).into_iter().take(4));
        let mut ev_ids: Vec<String> = super::strings(&intent["evidence_ids"]).into_iter().chain(super::strings(&signal["evidence_ids"])).collect();
        let mut seen = HashSet::new();
        ev_ids.retain(|x| seen.insert(x.clone()));
        ev_ids.truncate(MAX_LISTED);
        let calc = format!(
            "{} = {}{}",
            (0..4).map(|i| format!("{}% × {}", w[i], score_of(parts[i]).unwrap_or(0.0))).collect::<Vec<_>>().join(" + "),
            round(raw),
            if mult != 1.0 { format!(" × {} = {}", super::fit::fmt_num(round3(mult)), score) } else { String::new() }
        );
        json!({
            "score": jn(score),
            "factors": (0..4).map(|i| {
                let sc = score_of(parts[i]);
                json!({ "key": PARTS[i], "label": part_label(PARTS[i]), "points": jn(round(w[i] * sc.unwrap_or(0.0) / 100.0)), "max": jn(w[i]), "detail": match sc { None => "not available".to_string(), Some(x) => format!("{x} × {}%", w[i]) } })
            }).collect::<Vec<_>>(),
            "positives": (0..4).filter(|i| score_of(parts[*i]).unwrap_or(0.0) >= 60.0).map(|i| format!("{} {}", part_label(PARTS[i]), score_of(parts[i]).unwrap_or(0.0))).collect::<Vec<_>>(),
            "negatives": (0..4).filter(|i| score_of(parts[*i]).is_some_and(|x| x < 30.0)).map(|i| format!("{} only {}", part_label(PARTS[i]), score_of(parts[i]).unwrap_or(0.0))).collect::<Vec<_>>(),
            "missing": missing,
            "reliability": reliability(&used),
            "freshness": freshness(if used.is_empty() { &all_valued } else { &used }, now),
            "confidence": jn_opt(overall),
            "confidence_label": confidence_label(overall),
            "calculation": calc,
            "evidence_ids": ev_ids,
            "flags": flags,
        })
    };

    let mut ranked: Vec<&Valued> = valued.iter().filter(|v| v.e.topic_id.is_some() && v.value > 0.0).collect();
    ranked.sort_by(|a, b| b.value.partial_cmp(&a.value).unwrap_or(std::cmp::Ordering::Equal));
    let mut seen = HashSet::new();
    let topic_ids: Vec<String> = ranked.iter().filter_map(|v| v.e.topic_id.clone()).filter(|t| !t.is_empty() && seen.insert(t.clone())).take(10).collect();
    let evidence_at = active.iter().map(|e| e.detected_at.clone()).max_by(|a, b| cmp16(a, b));
    CompanyScores {
        fit: score_of(&fit_e),
        intent: intent_score,
        signal: signal_score,
        timing: score_of(&timing),
        opportunity: score_of(&opportunity),
        band,
        trend: trend_basis.and(trend),
        confidence: opportunity["confidence"].as_f64(),
        topic_ids,
        evidence_at,
        explanation: json!({ "fit": fit_e, "intent": intent, "signal": signal, "timing": timing, "opportunity": opportunity }),
    }
}
