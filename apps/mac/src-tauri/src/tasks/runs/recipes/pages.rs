//! packages/runs/src/recipes/pages.ts: one-clear-next-step, package-services-into-tiers, shorten-enquiry-form,
//! show-a-starting-price and show-testimonials-where-people-decide (params schema and steps). Each makes a new draft
//! of each climbOS page it applies to and asks to publish it, and reads the owner's own pages to write a fix brief.
//! Prices, tiers and quotes come only from what the owner entered or from Customer insights.

use serde_json::{json, Map, Value};

use crate::tasks::runs::actions::pages::puck::{parse_prices, parse_tiers};
use crate::tasks::runs::actions::pages::{url_list, LIMIT_LANDING, LIMIT_QUOTES, LIMIT_SITE};
use crate::tasks::runs::schemas::{clean_text, ids, is_js_space, line, obj, one_of, parse_object, phrase_list, slice, trim};
use crate::tasks::runs::types::{Recipe, StepSpec};

fn options(v: Option<&Value>, max: usize) -> Value {
    let Some(Value::Array(a)) = v else { return json!([]) };
    json!(a
        .iter()
        .take(max)
        .filter_map(|x| {
            let o = x.as_object();
            let id = o.and_then(|o| o.get("id")).and_then(Value::as_str).map(|s| slice(s, 500)).unwrap_or_default();
            if id.is_empty() {
                return None;
            }
            let label = clean_text(o.and_then(|o| o.get("label")), 120);
            Some(json!({ "id": id, "label": if label.is_empty() { id.clone() } else { label }, "detail": clean_text(o.and_then(|o| o.get("detail")), 160) }))
        })
        .collect::<Vec<_>>())
}

fn previews(v: Option<&Value>) -> Value {
    let entries: Vec<(String, Value)> = match v {
        Some(Value::Object(o)) => o.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        Some(Value::Array(a)) => a.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).collect(),
        _ => vec![],
    };
    let mut out = Map::new();
    for (k, val) in entries.into_iter().take(LIMIT_LANDING) {
        let s = clean_text(Some(&val), 160);
        if !s.is_empty() {
            out.insert(k.to_lowercase(), json!(s));
        }
    }
    Value::Object(out)
}

fn base(o: &Map<String, Value>) -> Vec<(&'static str, Value)> {
    vec![
        ("landing", options(o.get("landing"), 10)),
        ("pageIds", ids(o.get("pageIds"), LIMIT_LANDING)),
        ("site", options(o.get("site"), 20)),
        ("siteUrls", url_list(o.get("siteUrls"), LIMIT_SITE)),
        ("publish", one_of(o.get("publish"), &["yes", "no"], "yes")),
        ("preview", previews(o.get("preview"))),
    ]
}

/// lines(max): text kept line by line (markup and braces go, newlines stay).
fn lines(v: Option<&Value>, max: usize) -> Value {
    let Some(Value::String(s)) = v else { return json!("") };
    let cleaned: String = s.chars().filter(|c| !matches!(c, '<' | '>' | '{' | '}' | '\\')).map(|c| if ((c as u32) < 0x20 && c != '\n') || c as u32 == 0x7f { ' ' } else { c }).collect();
    let joined = cleaned.split('\n').map(trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n");
    json!(slice(&joined, max))
}

/// pagesRecipe's steps: edit and publish climbOS pages, then inspect and brief the owner's site.
fn steps(p: &Value, change: Option<Value>, site_change: Option<Value>) -> Vec<StepSpec> {
    let page_ids = p["pageIds"].as_array().cloned().unwrap_or_default();
    let site_urls = p["siteUrls"].as_array().cloned().unwrap_or_default();
    let mut out = vec![];
    if let Some(change) = change.filter(|_| !page_ids.is_empty()) {
        let preview: Vec<Value> = page_ids.iter().filter_map(|id| p["preview"].get(id.as_str().unwrap_or_default()).cloned()).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())).collect();
        out.push(StepSpec::new("edit", "pages.edit", json!({ "pageIds": page_ids, "change": change, "preview": preview })));
        out.push(StepSpec::new("publish", "pages.publish", json!({ "from": "edit", "enabled": p["publish"] == json!("yes") })));
    }
    if let Some(sc) = site_change {
        if !site_urls.is_empty() || out.is_empty() {
            out.push(StepSpec::new("inspect", "pages.inspect", json!({ "urls": site_urls })));
            out.push(StepSpec::new("brief", "pages.site_brief", json!({ "from": "inspect", "change": sc })));
        }
    }
    if out.is_empty() {
        out.push(StepSpec::new("inspect", "pages.inspect", json!({ "urls": [] })));
    }
    out
}

fn no_space(s: &str) -> bool {
    !s.is_empty() && !s.chars().any(is_js_space)
}

/// anyHref() in one-clear-next-step.
fn any_href(h: &str) -> bool {
    let lower = h.to_lowercase();
    if let Some(rest) = h.strip_prefix('#') {
        return !rest.is_empty() && rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    }
    for p in ["mailto:", "tel:", "http://", "https://"] {
        if lower.starts_with(p) {
            return no_space(&h[p.len()..]);
        }
    }
    h.strip_prefix('/').is_some_and(|rest| !rest.chars().any(is_js_space))
}

// ---------------------------------------------------------------- one-clear-next-step

fn cta_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.extend([
            ("ctaLabel", line(o.get("ctaLabel"), 40, "")),
            ("ctaHref", line(o.get("ctaHref"), 300, "#contact")),
            ("ctaHeading", line(o.get("ctaHeading"), 80, "Ready when you are")),
            ("siteHref", line(o.get("siteHref"), 300, "")),
        ]);
        obj(f)
    })
}

fn cta_steps(p: &Value) -> Vec<StepSpec> {
    let label = p["ctaLabel"].as_str().unwrap_or_default();
    let (change, site) = if label.is_empty() {
        (None, None)
    } else {
        let href = p["ctaHref"].as_str().unwrap_or_default();
        let site_href = p["siteHref"].as_str().unwrap_or_default();
        (
            Some(json!({ "kind": "cta", "label": label, "href": if any_href(href) { href } else { "#contact" }, "heading": p["ctaHeading"] })),
            Some(json!({ "kind": "cta", "label": label, "href": if any_href(site_href) { site_href } else { "/contact" }, "heading": p["ctaHeading"] })),
        )
    };
    steps(p, change, site)
}

// ---------------------------------------------------------------- package-services-into-tiers

fn tiers_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.extend([("tiers", lines(o.get("tiers"), 1200)), ("highlight", line(o.get("highlight"), 40, "")), ("heading", line(o.get("heading"), 80, "Packages"))]);
        obj(f)
    })
}

fn tiers_steps(p: &Value) -> Vec<StepSpec> {
    let tiers = parse_tiers(p["tiers"].as_str().unwrap_or_default(), 4);
    let change = (tiers.len() >= 2).then(|| {
        let want = p["highlight"].as_str().unwrap_or_default().to_lowercase();
        let h = tiers.iter().position(|t| t["name"].as_str().unwrap_or_default().to_lowercase() == want).unwrap_or((tiers.len() - 1) / 2);
        json!({ "kind": "tiers", "tiers": tiers, "highlight": h, "heading": p["heading"] })
    });
    steps(p, change.clone(), change)
}

// ---------------------------------------------------------------- shorten-enquiry-form

fn form_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.extend([("keep", json!(phrase_list(o.get("keep"), 3, 20))), ("replyTime", line(o.get("replyTime"), 60, ""))]);
        obj(f)
    })
}

fn form_steps(p: &Value) -> Vec<StepSpec> {
    let keep: Vec<&str> = p["keep"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let change = json!({ "kind": "form", "keepName": keep.contains(&"name"), "keepPhone": keep.contains(&"phone"), "keepMessage": keep.contains(&"message"), "replyTime": p["replyTime"] });
    steps(p, Some(change.clone()), Some(change))
}

// ---------------------------------------------------------------- show-a-starting-price

fn price_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.push(("prices", lines(o.get("prices"), 1200)));
        obj(f)
    })
}

fn price_steps(p: &Value) -> Vec<StepSpec> {
    let items = parse_prices(p["prices"].as_str().unwrap_or_default(), 8);
    let change = (!items.is_empty()).then(|| json!({ "kind": "price", "items": items }));
    steps(p, change.clone(), change)
}

// ---------------------------------------------------------------- show-testimonials-where-people-decide

fn quotes_parse(v: &Value) -> Result<Value, String> {
    parse_object(v, |o| {
        let mut f = base(o);
        f.extend([("quotesAvail", options(o.get("quotesAvail"), 20)), ("quoteIds", ids(o.get("quoteIds"), LIMIT_QUOTES)), ("permission", json!(phrase_list(o.get("permission"), 1, 3)))]);
        obj(f)
    })
}

fn quotes_steps(p: &Value) -> Vec<StepSpec> {
    let ids = p["quoteIds"].as_array().cloned().unwrap_or_default();
    let allowed = p["permission"].as_array().is_some_and(|a| a.iter().any(|x| x == "yes"));
    let change = (!ids.is_empty() && allowed).then(|| json!({ "kind": "quotes", "quotes": ids.iter().map(|id| json!({ "id": id, "text": "", "name": "", "role": "" })).collect::<Vec<_>>(), "permission": true }));
    steps(p, change.clone(), change)
}

pub static RECIPES: &[Recipe] = &[
    Recipe { key: "one-clear-next-step", parse: cta_parse, steps: cta_steps, checklist: false },
    Recipe { key: "package-services-into-tiers", parse: tiers_parse, steps: tiers_steps, checklist: false },
    Recipe { key: "shorten-enquiry-form", parse: form_parse, steps: form_steps, checklist: false },
    Recipe { key: "show-a-starting-price", parse: price_parse, steps: price_steps, checklist: false },
    Recipe { key: "show-testimonials-where-people-decide", parse: quotes_parse, steps: quotes_steps, checklist: false },
];
