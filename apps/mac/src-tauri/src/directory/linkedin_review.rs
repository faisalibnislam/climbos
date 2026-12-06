//! The LinkedIn profile a Directory enrich finds, and the email check's date (src/engine/directory/linkedin-review.ts,
//! docs/action-results.md).
//!
//! Every paid LinkedIn search is kept as a note row (directory_changes, kind 'note', field 'linkedin_search', value the
//! profile URL or '' when nothing matched, with the match's confidence), synced to the team, whether or not it was
//! applied. A re-run within the part's freshness window (30 days) reuses it and never pays again. A confident match
//! (the full name in the profile's title plus the company named) is saved to the record at once as a finding. A weaker
//! one (first name only) is a "Possible LinkedIn" on the person until someone accepts it (an edit row) or rejects it;
//! both write a 'linkedin_decision' note, so the same URL is never suggested again.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{json, Map, Value};

use climbos_directory::local::model::parse_token;
use climbos_directory::local::store::DirectoryStore;
use climbos_directory::local::DuckConn;

use super::merged::{ChangeInput, DirectoryModel};
use super::pg::Pg;
use super::types::{Caller, RpcError, RpcResult};
use crate::db::values::iso_from_unix_ms;

/// A match at least this sure is saved at once (pickProfile(): full name and company 0.8, first name and company 0.55).
pub const LINKEDIN_SAVE_MIN: f64 = 0.8;
pub const LINKEDIN_SEARCH_FIELD: &str = "linkedin_search";
pub const LINKEDIN_DECISION_FIELD: &str = "linkedin_decision";
/// The LinkedIn part's freshness window (packages/leads manual-run PARTS.linkedin.maxAgeDays).
pub const LINKEDIN_MAX_AGE_DAYS: f64 = 30.0;
const DAY: f64 = 86_400_000.0;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LinkedInSearch {
    pub url: Option<String>,
    pub confidence: f64,
    /// When it was searched (ISO).
    pub at: String,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LinkedInState {
    pub search: Option<LinkedInSearch>,
    /// URL -> "accepted" or "rejected".
    pub decided: HashMap<String, String>,
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Epoch ms of a timestamp as Postgres writes it as text ("2026-12-03 10:00:00.123+00", "...+05:30") or as ISO
/// ("2026-12-03T10:00:00.123Z"), the way JavaScript's Date reads both.
pub fn parse_timestamp_ms(t: &str) -> Option<i64> {
    let t = t.trim();
    let (date, rest) = t.split_at(t.find([' ', 'T'])?);
    let rest = &rest[1..];
    let mut dp = date.split('-');
    let (y, mo, d): (i64, i64, i64) = (dp.next()?.parse().ok()?, dp.next()?.parse().ok()?, dp.next()?.parse().ok()?);
    let tz_at = rest.find(['+', '-', 'Z']).unwrap_or(rest.len());
    let (time, tz) = rest.split_at(tz_at);
    let mut tp = time.split(':');
    let (h, mi): (i64, i64) = (tp.next()?.parse().ok()?, tp.next()?.parse().ok()?);
    let sec: f64 = tp.next().unwrap_or("0").parse().ok()?;
    let offset_min = match tz.chars().next() {
        Some(sign @ ('+' | '-')) => {
            let body = &tz[1..];
            let (oh, om) = match body.split_once(':') {
                Some((h, m)) => (h.parse::<i64>().ok()?, m.parse::<i64>().ok()?),
                None if body.len() > 2 => (body[..2].parse::<i64>().ok()?, body[2..].parse::<i64>().ok()?),
                None => (body.parse::<i64>().ok()?, 0),
            };
            let o = oh * 60 + om;
            if sign == '-' {
                -o
            } else {
                o
            }
        }
        _ => 0,
    };
    let ms = (days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60) * 1000 + (sec * 1000.0).round() as i64;
    Some(ms - offset_min * 60_000)
}

/// The latest LinkedIn search and every decision for these person keys.
pub fn linked_in_states(pg: &Pg, keys: &[String]) -> Result<HashMap<String, LinkedInState>, String> {
    let mut out: HashMap<String, LinkedInState> = HashMap::new();
    if keys.is_empty() {
        return Ok(out);
    }
    let r = pg.query(
        "select record_key as k, field, value, confidence, made_at::text as at, detail from public.directory_changes
      where record_key = any($1::text[]) and kind = 'note' and field in ($2, $3) order by made_at, id",
        &[json!(keys), json!(LINKEDIN_SEARCH_FIELD), json!(LINKEDIN_DECISION_FIELD)],
    )?;
    for x in r {
        let k = x.get("k").and_then(Value::as_str).unwrap_or_default().to_string();
        let value = x.get("value").and_then(Value::as_str).unwrap_or_default().to_string();
        let st = out.entry(k).or_default();
        if x.get("field").and_then(Value::as_str) == Some(LINKEDIN_SEARCH_FIELD) {
            let at = x.get("at").and_then(Value::as_str).and_then(parse_timestamp_ms).unwrap_or(0);
            st.search = Some(LinkedInSearch {
                url: (!value.is_empty()).then_some(value),
                confidence: x.get("confidence").and_then(Value::as_f64).unwrap_or(0.0),
                at: iso_from_unix_ms(at),
                title: x.get("detail").and_then(|d| d.get("title")).and_then(Value::as_str).map(str::to_string),
            });
        } else if !value.is_empty() {
            let accepted = x.get("detail").and_then(|d| d.get("decision")).and_then(Value::as_str) == Some("accepted");
            st.decided.insert(value, if accepted { "accepted" } else { "rejected" }.into());
        }
    }
    Ok(out)
}

/// Whether a stored search is still fresh enough to reuse instead of paying again (the part's window; Force doesn't
/// change it). `now` in epoch ms.
pub fn search_reusable(s: Option<&LinkedInSearch>, now: f64) -> bool {
    s.and_then(|s| parse_timestamp_ms(&s.at)).is_some_and(|at| now - (at as f64) < LINKEDIN_MAX_AGE_DAYS * DAY)
}

/// A weak match nobody has decided on yet, for a person without a LinkedIn profile.
pub fn candidate_of(state: Option<&LinkedInState>, has_linkedin: bool) -> Option<LinkedInSearch> {
    let st = state?;
    let s = st.search.as_ref()?;
    let url = s.url.as_ref()?;
    if has_linkedin || s.confidence >= LINKEDIN_SAVE_MIN || st.decided.contains_key(url) {
        return None;
    }
    Some(s.clone())
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LinkedInCandidate {
    pub url: String,
    pub title: Option<String>,
    pub found_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PageExtras {
    pub email_checked_at: Option<String>,
    pub email_checked_by: Option<String>,
    pub linkedin_candidate: Option<LinkedInCandidate>,
}

/// For one page of search results (person ids): when each email was last checked (the email_status provenance, when
/// it came from a check), and a Possible LinkedIn waiting for review. One small query each, like pagePhones().
pub fn page_extras(c: &DuckConn, store: &DirectoryStore, pg: &Pg, ids: &[i64]) -> Result<HashMap<i64, PageExtras>, String> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let prov = c.rows(
        &format!(
            "select id, coalesce(prov.email_status, src_tok) as tok, email, linkedin_url from {} where id in ({})",
            store.visible_sql(),
            ids.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ")
        ),
        &[],
    )?;
    extras_of(pg, &prov)
}

/// page_extras() from rows already looked up (id, tok, email, linkedin_url: search.rs page_people()).
pub fn extras_of(pg: &Pg, prov: &[Map<String, Value>]) -> Result<HashMap<i64, PageExtras>, String> {
    let mut out = HashMap::new();
    let mut key_of: HashMap<i64, String> = HashMap::new();
    for p in prov {
        let Some(id) = p.get("id").and_then(Value::as_i64) else { continue };
        let email = p.get("email").and_then(Value::as_str).filter(|x| !x.is_empty());
        let li = p.get("linkedin_url").and_then(Value::as_str).filter(|x| !x.is_empty());
        if let Some(k) = email.map(|e| format!("e:{e}")).or_else(|| li.map(|l| format!("l:{l}"))) {
            key_of.insert(id, k);
        }
    }
    let mut keys: Vec<String> = key_of.values().cloned().collect();
    keys.sort();
    keys.dedup();
    let states = linked_in_states(pg, &keys)?;
    for p in prov {
        let Some(id) = p.get("id").and_then(Value::as_i64) else { continue };
        let t = parse_token(p.get("tok").and_then(Value::as_str));
        let checked = t.filter(|t| t.source == "email_check" || t.source == "reacher");
        let has_li = p.get("linkedin_url").and_then(Value::as_str).is_some_and(|x| !x.is_empty());
        let cand = candidate_of(key_of.get(&id).and_then(|k| states.get(k)), has_li);
        out.insert(
            id,
            PageExtras {
                email_checked_at: checked.as_ref().map(|t| iso_from_unix_ms(t.at)),
                email_checked_by: checked.map(|t| t.source),
                linkedin_candidate: cand.map(|c| LinkedInCandidate { url: c.url.unwrap_or_default(), title: c.title, found_at: c.at }),
            },
        );
    }
    Ok(out)
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { *c == b'-' } else { c.is_ascii_hexdigit() })
}

/// Accept or Reject a Possible LinkedIn (Find's person sheet), for anyone who can edit the workspace:
///   rpc climbos_directory_linkedin_decide { ws, id, url, decision: "accept" | "reject" } -> { linkedin_url }
/// Accept saves it to the record (an edit row, folded in at once); both keep the decision so it isn't suggested again.
/// `require_member` and `can_edit` are the RPC layer's workspace checks.
pub fn linked_in_decide(
    model: &DirectoryModel,
    a: &Value,
    caller: &Caller,
    require_member: &dyn Fn(&Caller, &str) -> Result<(), RpcError>,
    can_edit: &dyn Fn(&Caller, &str) -> Result<bool, RpcError>,
) -> RpcResult {
    let ws = a.get("ws").and_then(Value::as_str).filter(|w| is_uuid(w)).ok_or_else(|| RpcError::new(403, "42501", "Workspace not found."))?;
    require_member(caller, ws)?;
    if !can_edit(caller, ws)? {
        return Err(RpcError::new(403, "42501", "You can't change Directory records in this workspace."));
    }
    let decision = match a.get("decision").and_then(Value::as_str) {
        Some("accept") => "accepted",
        Some("reject") => "rejected",
        _ => return Err(RpcError::new(400, "22023", "Accept or reject the LinkedIn profile.")),
    };
    let id = match a.get("id") {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
    .filter(|x| x.fract() == 0.0 && *x > 0.0 && *x <= 9_007_199_254_740_991.0)
    .map(|x| x as i64);
    let p = match id {
        Some(id) => model.person(id)?,
        None => None,
    };
    let (Some(p), Some(id)) = (p, id) else {
        return Err(RpcError::new(404, "P0002", "That person isn't in the Directory any more."));
    };
    let key = p.get("key").and_then(Value::as_str).unwrap_or_default().to_string();
    let has_li = p.get("linkedin_url").and_then(Value::as_str).is_some_and(|x| !x.is_empty());
    let states = linked_in_states(&model.pg, std::slice::from_ref(&key))?;
    let cand = candidate_of(states.get(&key), has_li);
    let url = match cand.and_then(|c| c.url) {
        Some(u) if a.get("url").and_then(Value::as_str) == Some(u.as_str()) => u,
        _ => return Err(RpcError::new(409, "P0001", "That possible LinkedIn profile was already decided. Reopen the person to see it.")),
    };
    let me = caller.sub().map(str::to_string);
    let mut changes = vec![ChangeInput {
        record_key: key.clone(),
        person_id: Some(id),
        kind: "note".into(),
        field: Some(LINKEDIN_DECISION_FIELD.into()),
        value: Some(url.clone()),
        source: "edit".into(),
        detail: Some(json!({ "decision": decision })),
        made_by: me.clone(),
        workspace_id: Some(ws.to_string()),
        ..Default::default()
    }];
    if decision == "accepted" {
        changes.push(ChangeInput {
            record_key: key,
            person_id: Some(id),
            kind: "edit".into(),
            field: Some("linkedin_url".into()),
            value: Some(url.clone()),
            source: "edit".into(),
            confidence: Some(1.0),
            made_by: me,
            workspace_id: Some(ws.to_string()),
            ..Default::default()
        });
    }
    model.add_changes(&changes)?;
    if decision == "accepted" {
        model.apply_pending_now(None)?;
    }
    Ok(json!({ "linkedin_url": if decision == "accepted" { Value::String(url) } else { Value::Null } }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_postgres_and_iso_times() {
        assert_eq!(parse_timestamp_ms("1970-01-01 00:00:01+00"), Some(1000));
        assert_eq!(parse_timestamp_ms("2026-12-03 10:00:00.123+00"), parse_timestamp_ms("2026-12-03T10:00:00.123Z"));
        assert_eq!(parse_timestamp_ms("2026-12-03 15:30:00+05:30"), parse_timestamp_ms("2026-12-03T10:00:00Z"));
        assert_eq!(iso_from_unix_ms(parse_timestamp_ms("2026-12-03 10:00:00.5-01").unwrap()), "2026-12-03T11:00:00.500Z");
    }

    #[test]
    fn candidates_and_reuse() {
        let at = iso_from_unix_ms(1_000_000_000_000);
        let weak = LinkedInSearch { url: Some("linkedin.com/in/x".into()), confidence: 0.55, at: at.clone(), title: None };
        let mut st = LinkedInState { search: Some(weak.clone()), decided: HashMap::new() };
        assert_eq!(candidate_of(Some(&st), false), Some(weak.clone()));
        assert_eq!(candidate_of(Some(&st), true), None);
        st.decided.insert("linkedin.com/in/x".into(), "rejected".into());
        assert_eq!(candidate_of(Some(&st), false), None);
        let sure = LinkedInState { search: Some(LinkedInSearch { confidence: 0.8, ..weak.clone() }), decided: HashMap::new() };
        assert_eq!(candidate_of(Some(&sure), false), None);
        assert!(search_reusable(Some(&weak), 1_000_000_000_000.0 + 29.0 * DAY));
        assert!(!search_reusable(Some(&weak), 1_000_000_000_000.0 + 31.0 * DAY));
        assert!(!search_reusable(None, 0.0));
        assert!(is_uuid("0f8fad5b-d9cb-469f-a165-70867728950e"));
        assert!(!is_uuid("nope"));
    }
}
