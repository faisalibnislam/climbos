//! packages/leads/src/intel-sources/leadership.ts: executives (C-level, presidents, managing directors and VPs) on a
//! company's team page, remembered between checks as a one-way hash of their name (never the name), and the changes
//! between two checks (teamChanges).

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::super::signals::SignalDraft;
use super::super::{cut, len16, squash, trim};
use crate::js_re;
use crate::tasks::crypto::sha256_hex;

/// A person between checks: their name's hash, never the name (TeamExec).
#[derive(Debug, Clone, PartialEq)]
pub struct TeamExec {
    pub h: String,
    pub role: String,
    /// "c_level", "president" or "vp".
    pub level: String,
    pub missing: Option<f64>,
}

impl TeamExec {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "h": self.h, "role": self.role, "level": self.level });
        if let Some(m) = self.missing {
            v["missing"] = super::super::jn(m);
        }
        v
    }

    pub fn from_json(v: &Value) -> TeamExec {
        let s = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        TeamExec { h: s("h"), role: s("role"), level: s("level"), missing: v["missing"].as_f64() }
    }
}

/// TeamState: the executives, how many people the page listed and when.
#[derive(Debug, Clone, PartialEq)]
pub struct TeamState {
    pub execs: Vec<TeamExec>,
    pub people: f64,
    pub at: String,
}

impl TeamState {
    pub fn to_json(&self) -> Value {
        json!({ "execs": self.execs.iter().map(TeamExec::to_json).collect::<Vec<_>>(), "people": super::super::jn(self.people), "at": self.at })
    }

    /// A stored state (`execs` an array), else None.
    pub fn from_json(v: &Value) -> Option<TeamState> {
        let execs = v["execs"].as_array()?;
        Some(TeamState { execs: execs.iter().map(TeamExec::from_json).collect(), people: v["people"].as_f64().unwrap_or(0.0), at: v["at"].as_str().unwrap_or_default().to_string() })
    }
}

pub const TEAM_STOP_AFTER_MISSES: f64 = 2.0;

/// `s.replace(/\b\w/g, (c) => c.toUpperCase())`.
fn title_words(s: &str) -> String {
    js_re!(r"\b\w").replace_all(s, |c: &regex::Captures| c[0].to_uppercase()).into_owned()
}

/// execRole: the executive level and a plain role label for a title; None for anyone else.
pub fn exec_role(title: Option<&str>) -> Option<(&'static str, String)> {
    let t = trim(&squash(title.unwrap_or(""))).to_string();
    if t.is_empty() || len16(&t) > 120 {
        return None;
    }
    // Assistants and executive assistants to an executive are not executives.
    if js_re!(r"\b(assistant|associate|deputy|intern|ea to|pa to)\b", i).is_match(&t) {
        return None;
    }
    let c_level: [(&regex::Regex, &str); 13] = [
        (js_re!(r"\b(ceo|chief executive( officer)?)\b", i), "Chief Executive Officer"),
        (js_re!(r"\b(cfo|chief financial officer|chief finance officer)\b", i), "Chief Financial Officer"),
        (js_re!(r"\b(coo|chief operating officer|chief operations officer)\b", i), "Chief Operating Officer"),
        (js_re!(r"\b(cto|chief technology officer|chief technical officer)\b", i), "Chief Technology Officer"),
        (js_re!(r"\b(cmo|chief marketing officer)\b", i), "Chief Marketing Officer"),
        (js_re!(r"\b(cro|chief revenue officer)\b", i), "Chief Revenue Officer"),
        (js_re!(r"\b(cio|chief information officer)\b", i), "Chief Information Officer"),
        (js_re!(r"\b(ciso|chief information security officer|chief security officer)\b", i), "Chief Information Security Officer"),
        (js_re!(r"\b(cpo|chief product officer)\b", i), "Chief Product Officer"),
        (js_re!(r"\b(chro|chief people officer|chief human resources officer)\b", i), "Chief People Officer"),
        (js_re!(r"\b(cdo|chief data officer|chief digital officer)\b", i), "Chief Data or Digital Officer"),
        (js_re!(r"\b(cso|chief sales officer|chief strategy officer)\b", i), "Chief Sales or Strategy Officer"),
        (js_re!(r"\bchief [a-z]+ officer\b", i), ""),
    ];
    for (re, label) in c_level {
        if let Some(m) = re.find(&t) {
            return Some(("c_level", if label.is_empty() { title_words(m.as_str()) } else { label.to_string() }));
        }
    }
    if js_re!(r"\b(managing director)\b", i).is_match(&t) {
        return Some(("c_level", "Managing Director".into()));
    }
    if js_re!(r"\bpresident\b", i).is_match(&t) && !js_re!(r"\bvice[- ]president\b", i).is_match(&t) {
        return Some(("president", "President".into()));
    }
    let vp = js_re!(r"\b(?:s?vp|e?vp|senior vice[- ]president|executive vice[- ]president|vice[- ]president)\b(?:\s*(?:,|of|-|–)?\s*([a-z][a-z &/]{2,40}))?", i).captures(&t)?;
    let area = vp.get(1).map(|a| js_re!(r"\s+(and|at|for)$", i).replace(trim(a.as_str()), "").into_owned()).filter(|a| !a.is_empty());
    Some(("vp", format!("VP{}", area.map(|a| format!(" of {}", title_words(&a))).unwrap_or_default())))
}

/// nameHash: a short one-way hash of the normalised name with the company's domain.
pub fn name_hash(name: &str, domain: &str) -> String {
    let n = super::super::news::strip_accents(name).to_lowercase();
    let n = js_re!(r"[^a-z]+").replace_all(&n, " ");
    let basis = format!("{}\u{0}{}", domain.to_lowercase(), trim(&n));
    cut(&sha256_hex(basis.as_bytes()), 16)
}

/// teamExecs: the executives among the people a team page lists (names hashed), at most 60.
pub fn team_execs(people: &[(String, Option<String>)], domain: &str) -> Vec<TeamExec> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for (name, role) in people {
        let Some((level, role)) = exec_role(role.as_deref()) else { continue };
        if trim(name).is_empty() {
            continue;
        }
        let h = name_hash(name, domain);
        if seen.insert(h.clone()) {
            out.push(TeamExec { h, role, level: level.into(), missing: None });
        }
    }
    out.truncate(60);
    out
}

/// teamChanges: today's executives against the last state. New people with an executive title (or someone moving
/// into one) are a signal; someone missing for TEAM_STOP_AFTER_MISSES checks in a row is a departure.
pub fn team_changes(prev: Option<&TeamState>, now: &[TeamExec], at: &str, url: Option<&str>, people_now: f64) -> (Vec<SignalDraft>, TeamState) {
    let day = cut(at, 10);
    // Nothing readable today: keep the last state as it was.
    if let Some(p) = prev {
        if !p.execs.is_empty() && now.is_empty() {
            return (vec![], TeamState { at: at.into(), ..p.clone() });
        }
    }
    let Some(prev) = prev else { return (vec![], TeamState { execs: now.to_vec(), people: people_now, at: at.into() }) };
    let before: HashMap<&str, &TeamExec> = prev.execs.iter().map(|e| (e.h.as_str(), e)).collect();
    let seen: HashSet<&str> = now.iter().map(|e| e.h.as_str()).collect();
    let base = |title: String, reason: String, detail: Value, strength: f64, key: String| {
        let mut s = SignalDraft::new("leadership", title, detail);
        s.reason = Some(reason);
        s.strength = Some(strength);
        s.event_at = Some(at.into());
        s.source = Some("team_page".into());
        s.source_url = url.map(str::to_string);
        s.dedupe_key = Some(key);
        s
    };
    let mut signals = Vec::new();
    for e in now {
        let was = before.get(e.h.as_str()).copied();
        if was.is_some_and(|w| w.role == e.role) {
            continue;
        }
        let strength = if e.level == "vp" { 0.7 } else { 0.8 };
        let detail = json!({ "role": e.role, "level": e.level, "change": if was.is_some() { "role_change" } else { "joined" }, "previous_role": was.map(|w| w.role.clone()) });
        signals.push(match was {
            Some(w) => base(format!("Now listed as {} on their team page (was {})", e.role, w.role), format!("Executive role change: {}", e.role), detail, strength, format!("team:role:{}:{}", e.h, e.role.to_lowercase())),
            None => base(format!("New {} on their team page", e.role), format!("New {}", e.role), detail, strength, format!("team:join:{}:{}", e.h, e.role.to_lowercase())),
        });
    }
    let vanished: Vec<&TeamExec> = prev.execs.iter().filter(|e| !seen.contains(e.h.as_str())).collect();
    // Most of the leadership gone at once (three or more): a redesign or a page we read differently, not news.
    let redesign = vanished.len() >= 3 && vanished.len() as f64 > prev.execs.len() as f64 / 2.0;
    let mut kept: Vec<TeamExec> = now.to_vec();
    for e in vanished {
        if redesign {
            kept.push(e.clone());
            continue;
        }
        let missing = e.missing.unwrap_or(0.0) + 1.0;
        if missing >= TEAM_STOP_AFTER_MISSES {
            let strength = if e.level == "vp" { 0.6 } else { 0.7 };
            signals.push(base(format!("{} no longer on their team page", e.role), format!("{} left", e.role), json!({ "role": e.role, "level": e.level, "change": "left" }), strength, format!("team:left:{}:{day}", e.h)));
            continue;
        }
        kept.push(TeamExec { missing: Some(missing), ..e.clone() });
    }
    kept.truncate(80);
    (signals, TeamState { execs: kept, people: people_now, at: at.into() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roles_and_changes() {
        assert_eq!(exec_role(Some("Co-founder & CEO")), Some(("c_level", "Chief Executive Officer".into())));
        assert_eq!(exec_role(Some("Executive Assistant to the CEO")), None);
        assert_eq!(exec_role(Some("Chief Happiness Officer")), Some(("c_level", "Chief Happiness Officer".into())));
        assert_eq!(exec_role(Some("SVP, global sales and")), Some(("vp", "VP of Global Sales".into())));
        assert_eq!(exec_role(Some("Vice President")), Some(("vp", "VP".into())));
        assert_eq!(exec_role(Some("President")), Some(("president", "President".into())));
        assert_eq!(name_hash("José  Núñez", "Acme.com"), name_hash("jose nunez", "acme.com"));
        let people = vec![("Ann Lee".to_string(), Some("CEO".to_string())), ("Bo Ray".to_string(), Some("Engineer".to_string())), ("Ann Lee".to_string(), Some("CTO".to_string()))];
        let execs = team_execs(&people, "acme.com");
        assert_eq!(execs.len(), 1);
        let (s, st) = team_changes(None, &execs, "2026-11-20T00:00:00.000Z", None, 2.0);
        assert!(s.is_empty() && st.execs.len() == 1);
        let cto = vec![TeamExec { role: "Chief Technology Officer".into(), ..execs[0].clone() }];
        let (s, _) = team_changes(Some(&st), &cto, "2026-11-27T00:00:00.000Z", Some("https://acme.com/team"), 2.0);
        assert_eq!(s[0].dedupe_key.as_deref(), Some(format!("team:role:{}:chief technology officer", execs[0].h).as_str()));
    }
}
