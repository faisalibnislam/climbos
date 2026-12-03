//! packages/runs/src/site/search.ts: Search Console maths: the last 28 days against the 28 before, page by page, and
//! why a page lost clicks (clicks = impressions x click-through rate, so a fall splits exactly into the two parts).

use serde_json::{json, Value};

use crate::tasks::runs::schemas::{js_round, n, num, strings};

const DAY: f64 = 86_400_000.0;
pub const SEARCH_LAG_DAYS: f64 = 3.0;

fn iso_day(ms: f64) -> String {
    crate::tasks::js::iso(ms)[..10].to_string()
}

/// windows(): the last `days` complete days (ending three days ago) and the `days` before.
pub fn windows(now_ms: f64, days: f64) -> Value {
    let day_start = (now_ms / DAY).floor() * DAY;
    let end = day_start - SEARCH_LAG_DAYS * DAY;
    let start = end - (days - 1.0) * DAY;
    json!({ "current": { "start": iso_day(start), "end": iso_day(end) }, "previous": { "start": iso_day(start - days * DAY), "end": iso_day(start - DAY) } })
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Numbers {
    pub clicks: f64,
    pub impressions: f64,
    pub ctr: f64,
    pub position: f64,
}

impl Numbers {
    pub fn to_json(&self) -> Value {
        json!({ "clicks": num(self.clicks), "impressions": num(self.impressions), "ctr": num(self.ctr), "position": num(self.position) })
    }
    pub fn read(v: &Value) -> Numbers {
        let g = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
        Numbers { clicks: g("clicks"), impressions: g("impressions"), ctr: g("ctr"), position: g("position") }
    }
}

/// byPage(): rows summed per page, position weighted by impressions, in first-seen order.
pub fn by_page(rows: &[Value]) -> Vec<(String, Numbers)> {
    let mut m: Vec<(String, (f64, f64, f64))> = vec![];
    for r in rows {
        let Some(url) = strings(r.get("keys")).into_iter().next().filter(|u| !u.is_empty()) else { continue };
        let (c, i, p) = (n(r, "clicks"), n(r, "impressions"), n(r, "position"));
        match m.iter_mut().find(|(u, _)| *u == url) {
            Some((_, e)) => {
                e.0 += c;
                e.1 += i;
                e.2 += p * i;
            }
            None => m.push((url, (c, i, p * i))),
        }
    }
    m.into_iter().map(|(u, (c, i, pw))| (u, Numbers { clicks: c, impressions: i, ctr: if i != 0.0 { c / i } else { 0.0 }, position: if i != 0.0 { pw / i } else { 0.0 } })).collect()
}

/// reasonFor(): why a page lost clicks.
pub fn reason_for(before: &Numbers, now: &Numbers, from_impressions: f64, from_ctr: f64) -> &'static str {
    if now.impressions == 0.0 {
        return "gone";
    }
    let drop = now.position - before.position;
    if drop >= 1.0 && drop >= before.position * 0.1 {
        return "position";
    }
    if from_impressions.abs() >= from_ctr.abs() {
        "impressions"
    } else {
        "ctr"
    }
}

/// comparePages(): every page's change (as the TypeScript's PageChange), losers first.
pub fn compare_pages(current: &[Value], previous: &[Value], min_clicks: f64) -> Vec<Value> {
    let now = by_page(current);
    let before = by_page(previous);
    let mut out: Vec<(String, Numbers, Numbers, f64, Value)> = vec![];
    for (url, b) in &before {
        if b.clicks < min_clicks {
            continue;
        }
        let nn = now.iter().find(|(u, _)| u == url).map(|(_, x)| *x).unwrap_or_default();
        let from_impressions = (nn.impressions - b.impressions) * b.ctr;
        let from_ctr = nn.impressions * (nn.ctr - b.ctr);
        let v = json!({
            "url": url,
            "before": b.to_json(),
            "now": nn.to_json(),
            "clicks": num(nn.clicks - b.clicks),
            "fromImpressions": num(from_impressions),
            "fromCtr": num(from_ctr),
            "positionDrop": num(if nn.impressions != 0.0 { nn.position - b.position } else { 0.0 }),
            "reason": reason_for(b, &nn, from_impressions, from_ctr),
        });
        out.push((url.clone(), *b, nn, nn.clicks - b.clicks, v));
    }
    out.sort_by(|a, b| {
        a.3.partial_cmp(&b.3)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(b.1.clicks.partial_cmp(&a.1.clicks).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| crate::tasks::js::locale_compare(&a.0, &b.0))
    });
    out.into_iter().map(|x| x.4).collect()
}

/// totals(): site totals for a window.
pub fn totals(rows: &[Value]) -> Numbers {
    let all: Vec<Value> = rows.iter().map(|r| {
        let mut x = r.clone();
        x["keys"] = json!(["all"]);
        x
    }).collect();
    by_page(&all).into_iter().next().map(|(_, x)| x).unwrap_or_default()
}

/// pct(): "12%" (rounded to a tenth, never "-0%").
pub fn pct(x: f64) -> String {
    let v = js_round(x * 1000.0) / 10.0;
    let t = format!("{}%", crate::tasks::social::text::num_str(v));
    if t == "-0%" {
        "0%".into()
    } else {
        t
    }
}

/// change(): percent change, or None when there was nothing before.
pub fn change(before: f64, now: f64) -> Option<f64> {
    (before != 0.0).then(|| (now - before) / before)
}

pub fn round1(x: f64) -> f64 {
    js_round(x * 10.0) / 10.0
}
