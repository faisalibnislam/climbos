//! packages/runs/src/actions/pages-puck.ts: the changes a run makes to a climbOS landing page's Puck document, the
//! check that the result is still a document the editor and the public page can render, and the owner-entered tiers
//! and prices. Documents are JSON; transforms never touch the live page (the run saves a new draft).

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::tasks::runs::schemas::{clean_str, is_js_space, len16, slice, trim};

// ---------------------------------------------------------------- the block model

#[derive(Clone, Copy)]
enum PropType {
    Text,
    Bool,
    Number,
    List(&'static [&'static str]),
    Items { items: &'static [&'static str], max: usize, bools: &'static [&'static str] },
    Slot,
}

use PropType::*;

const TONES: &[&str] = &["light", "muted", "accent", "dark"];

/// BLOCKS: apps/web/src/components/landing/puck-config.tsx's blocks and their props.
fn blocks(t: &str) -> Option<&'static [(&'static str, PropType)]> {
    const HERO: &[(&str, PropType)] = &[
        ("eyebrow", Text),
        ("headline", Text),
        ("subheadline", Text),
        ("primaryLabel", Text),
        ("primaryHref", Text),
        ("secondaryLabel", Text),
        ("secondaryHref", Text),
        ("imageUrl", Text),
        ("imageAlt", Text),
        ("align", List(&["left", "center"])),
        ("tone", List(TONES)),
    ];
    const FEATURES: &[(&str, PropType)] = &[("anchor", Text), ("heading", Text), ("intro", Text), ("columns", List(&["2", "3", "4"])), ("tone", List(TONES)), ("items", Items { items: &["title", "body"], max: 12, bools: &[] })];
    const TESTIMONIAL: &[(&str, PropType)] = &[("quote", Text), ("name", Text), ("role", Text), ("avatarUrl", Text), ("tone", List(TONES))];
    const PRICING: &[(&str, PropType)] = &[
        ("anchor", Text),
        ("heading", Text),
        ("intro", Text),
        ("tone", List(TONES)),
        ("plans", Items { items: &["name", "price", "period", "description", "features", "ctaLabel", "ctaHref"], max: 4, bools: &["highlighted"] }),
    ];
    const FAQ: &[(&str, PropType)] = &[("anchor", Text), ("heading", Text), ("tone", List(TONES)), ("items", Items { items: &["question", "answer"], max: 30, bools: &[] })];
    const CTA: &[(&str, PropType)] = &[("anchor", Text), ("heading", Text), ("body", Text), ("buttonLabel", Text), ("buttonHref", Text), ("tone", List(TONES))];
    const IMAGE: &[(&str, PropType)] = &[("src", Text), ("alt", Text), ("caption", Text), ("width", List(&["narrow", "wide", "full"])), ("tone", List(TONES))];
    const TEXT: &[(&str, PropType)] = &[("anchor", Text), ("heading", Text), ("body", Text), ("align", List(&["left", "center"])), ("tone", List(TONES))];
    const COLUMNS: &[(&str, PropType)] = &[("layout", List(&["1-1", "1-2", "2-1", "1-1-1"])), ("tone", List(TONES)), ("one", Slot), ("two", Slot), ("three", Slot)];
    const LEADFORM: &[(&str, PropType)] = &[
        ("anchor", Text),
        ("heading", Text),
        ("intro", Text),
        ("showName", Bool),
        ("showPhone", Bool),
        ("showMessage", Bool),
        ("buttonLabel", Text),
        ("consentText", Text),
        ("marketingText", Text),
        ("privacyUrl", Text),
        ("successMessage", Text),
        ("tone", List(TONES)),
    ];
    const LIVOFORM: &[(&str, PropType)] = &[("formId", Text), ("title", Text), ("height", Number)];
    Some(match t {
        "Hero" => HERO,
        "Features" => FEATURES,
        "Testimonial" => TESTIMONIAL,
        "Pricing" => PRICING,
        "Faq" => FAQ,
        "CallToAction" => CTA,
        "Image" => IMAGE,
        "Text" => TEXT,
        "Columns" => COLUMNS,
        "LeadForm" => LEADFORM,
        "Livoform" => LIVOFORM,
        _ => return None,
    })
}

const OPTIONAL: &[&str] = &["anchor", "marketingText", "privacyUrl"];
const HREF_PROPS: &[&str] = &["primaryHref", "secondaryHref", "buttonHref", "ctaHref"];

fn clean_chars(s: &str) -> bool {
    !s.is_empty() && s.chars().all(|c| !is_js_space(c) && !matches!(c, '<' | '>' | '"'))
}

fn starts_ci(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s.is_char_boundary(prefix.len()) && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}

/// isSafeHref(): an anchor, mailto/tel, http(s) or a site path (safeHref() in apps/web/src/lib/landing.ts).
pub fn is_safe_href(h: &str) -> bool {
    if h.is_empty() || h == "/" {
        return true;
    }
    if let Some(rest) = h.strip_prefix('#') {
        return rest.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    }
    for p in ["mailto:", "tel:"] {
        if starts_ci(h, p) {
            return clean_chars(&h[p.len()..]);
        }
    }
    for p in ["http://", "https://"] {
        if starts_ci(h, p) {
            return clean_chars(&h[p.len()..]);
        }
    }
    if let Some(rest) = h.strip_prefix('/') {
        let mut cs = rest.chars();
        return match cs.next() {
            Some(c) if c != '/' && !is_js_space(c) && !matches!(c, '<' | '>' | '"') => cs.all(|c| !is_js_space(c) && !matches!(c, '<' | '>' | '"')),
            _ => false,
        };
    }
    false
}

/// puckProblems(): every problem that would stop the editor or the public page rendering the document.
pub fn puck_problems(data: &Value) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let Some(d) = data.as_object() else { return vec!["The page isn't a Puck document.".into()] };
    if !d.get("root").is_some_and(|r| r.is_object()) {
        out.push("root must be an object.".into());
    }
    let Some(content) = d.get("content").filter(|c| c.is_array()) else {
        out.push("content must be a list of blocks.".into());
        return out;
    };
    if d.get("zones").is_some_and(|z| !z.is_object()) {
        out.push("zones must be an object.".into());
    }
    let mut ids: HashSet<String> = HashSet::new();
    visit(content, "content", 0, &mut out, &mut ids);
    if let Some(Value::Object(zones)) = d.get("zones") {
        for (name, zone) in zones {
            visit(zone, &format!("zones.{name}"), 1, &mut out, &mut ids);
        }
    }
    if len16(&data.to_string()) > 500_000 {
        out.push("The page is too large.".into());
    }
    out
}

fn visit(list: &Value, where_: &str, depth: usize, out: &mut Vec<String>, ids: &mut HashSet<String>) {
    let Some(list) = list.as_array() else {
        out.push(format!("{where_} must be a list."));
        return;
    };
    for (i, b) in list.iter().enumerate() {
        let at = format!("{where_}[{i}]");
        let is_obj = matches!(b, Value::Object(_) | Value::Array(_));
        if !is_obj {
            out.push(format!("{at} isn't a block."));
            continue;
        }
        let ty = b.get("type").and_then(Value::as_str);
        let Some((ty, spec)) = ty.and_then(|t| blocks(t).map(|s| (t, s))) else {
            out.push(format!("{at} has an unknown type."));
            continue;
        };
        let Some(p) = b.get("props").and_then(Value::as_object) else {
            out.push(format!("{at} has no props."));
            continue;
        };
        match p.get("id").and_then(Value::as_str) {
            Some(id) if !id.is_empty() => {
                if !ids.insert(id.to_string()) {
                    out.push(format!("{at} repeats the id {id}."));
                }
            }
            _ => out.push(format!("{at} has no id.")),
        }
        for (key, t) in spec {
            let v = p.get(*key);
            if v.is_none() && OPTIONAL.contains(key) {
                continue;
            }
            let bad = format!("{at} ({ty}) has a bad {key}.");
            match t {
                Text => match v.and_then(Value::as_str) {
                    None => out.push(bad),
                    Some(s) if HREF_PROPS.contains(key) && !is_safe_href(trim(s)) => out.push(bad),
                    _ => {}
                },
                Bool => {
                    if !v.is_some_and(Value::is_boolean) {
                        out.push(bad)
                    }
                }
                Number => {
                    if !v.is_some_and(Value::is_number) {
                        out.push(bad)
                    }
                }
                Slot => {
                    let Some(v) = v else { continue };
                    if depth > 0 {
                        out.push(bad);
                    } else {
                        visit(v, &format!("{at}.{key}"), depth + 1, out, ids);
                    }
                }
                List(l) => {
                    if !v.and_then(Value::as_str).is_some_and(|s| l.contains(&s)) {
                        out.push(bad)
                    }
                }
                Items { items, max, bools } => match v.and_then(Value::as_array) {
                    Some(a) if a.len() <= *max => {
                        for item in a {
                            let x = item.as_object();
                            let field = |k: &str| x.and_then(|o| o.get(k));
                            if items.iter().any(|k| !field(k).is_some_and(Value::is_string)) || bools.iter().any(|k| !field(k).is_some_and(Value::is_boolean)) {
                                out.push(bad.clone());
                                break;
                            }
                            if *key == "plans" {
                                if let Some(h) = field("ctaHref").and_then(Value::as_str) {
                                    if !is_safe_href(trim(h)) {
                                        out.push(bad.clone());
                                    }
                                }
                            }
                        }
                    }
                    _ => out.push(bad),
                },
            }
        }
    }
}

// ---------------------------------------------------------------- tiers and prices

fn price_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let s = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";
        Regex::new(&format!(r"(?i)(?:[$£€¥₹]{s}?[0-9]{{1,3}}(?:(?:[,.]|{s})[0-9]{{3}})*(?:\.[0-9]{{1,2}})?|[0-9]{{1,3}}(?:,[0-9]{{3}})*(?:\.[0-9]{{1,2}})?{s}?(?:USD|GBP|EUR|AUD|CAD|NZD|SGD|INR)(?-u:\b))")).unwrap()
    })
}

const SP: &str = r"[\t\n\x0B\x0C\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]";

fn re(cell: &'static OnceLock<Regex>, src: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(&src.replace("\\s", SP)).unwrap())
}

/// words(): text with leading and trailing separators taken off, cleaned.
fn words(s: &str) -> String {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = re(&R, r"^(?:\s|[,;:–—-])+|(?:\s|[,;:–—-])+$");
    clean_str(&r.replace_all(s, ""), 120)
}

fn strip_markup(raw: &str) -> String {
    trim(&raw.replace(['<', '>', '{', '}', '\\'], "")).to_string()
}

/// parseTiers(): one tier per line, "Starter, $499 a month, one page and a booking form".
pub fn parse_tiers(text: &str, max: usize) -> Vec<Value> {
    static PERIOD: OnceLock<Regex> = OnceLock::new();
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    let period_re = re(&PERIOD, r"(?i)^\s*(?:/\s?|a\s|an\s|per\s|each\s)?(month|year|week|day|hour|session|visit|project|mo|yr)(?-u:\b)");
    let split_re = re(&SPLIT, r"(?i)[,;\n]|\s+and\s+|:");
    let mut out = vec![];
    for raw in text.split('\n') {
        let line = strip_markup(raw);
        let Some(m) = price_re().find(&line) else { continue };
        let name = words(&line[..m.start()]);
        if name.is_empty() {
            continue;
        }
        let mut rest = line[m.end()..].to_string();
        let mut period_text = String::new();
        if let Some(c) = period_re.captures(&rest) {
            let p = c[1].to_lowercase();
            let p = if p == "mo" { "month".to_string() } else if p == "yr" { "year".to_string() } else { p };
            period_text = format!("/{p}");
            rest = rest[c.get(0).unwrap().end()..].to_string();
        }
        let includes: Vec<String> = split_re.split(&rest).map(words).filter(|s| len16(s) > 1).take(8).collect();
        out.push(json!({ "name": slice(&name, 40), "price": clean_str(m.as_str(), 20), "period": period_text, "includes": includes }));
        if out.len() >= max {
            break;
        }
    }
    out
}

/// parsePrices(): one offering per line, "Teeth whitening, from $250".
pub fn parse_prices(text: &str, max: usize) -> Vec<Value> {
    static FROM: OnceLock<Regex> = OnceLock::new();
    let from_re = re(&FROM, r"(?i)(?-u:\b)(from|starting at|starts at)\s*$");
    let mut out = vec![];
    for raw in text.split('\n') {
        let line = strip_markup(raw);
        let Some(m) = price_re().find(&line) else { continue };
        let before = &line[..m.start()];
        let from = from_re.is_match(before);
        let name = words(&from_re.replace(before, ""));
        if name.is_empty() {
            continue;
        }
        out.push(json!({ "name": slice(&name, 60), "price": format!("{}{}", if from { "From " } else { "" }, clean_str(m.as_str(), 20)), "note": slice(&words(&line[m.end()..]), 120) }));
        if out.len() >= max {
            break;
        }
    }
    out
}

// ---------------------------------------------------------------- transforms

/// What a transform gives: the new document, the changes in words, and whether anything changed.
pub struct Transformed {
    pub data: Value,
    pub changes: Vec<String>,
    pub changed: bool,
}

impl Transformed {
    pub fn to_json(&self) -> Value {
        json!({ "data": self.data, "changes": self.changes, "changed": self.changed })
    }
}

fn new_id(ty: &str, taken: &mut HashSet<String>) -> String {
    loop {
        let id = format!("{ty}-{}", &uuid::Uuid::new_v4().to_string()[..8]);
        if taken.insert(id.clone()) {
            return id;
        }
    }
}

fn all_ids(data: &Value) -> HashSet<String> {
    fn visit(list: &Value, ids: &mut HashSet<String>) {
        for b in list.as_array().map(Vec::as_slice).unwrap_or(&[]) {
            let Some(props) = b.get("props").and_then(Value::as_object) else { continue };
            if let Some(id) = props.get("id").and_then(Value::as_str) {
                ids.insert(id.to_string());
            }
            for v in props.values() {
                if let Some(a) = v.as_array() {
                    if a.iter().all(|x| x.as_object().is_some_and(|o| o.contains_key("type"))) {
                        visit(v, ids);
                    }
                }
            }
        }
    }
    let mut ids = HashSet::new();
    visit(&data["content"], &mut ids);
    if let Some(z) = data.get("zones").and_then(Value::as_object) {
        for v in z.values() {
            visit(v, &mut ids);
        }
    }
    ids
}

fn st(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn block(ty: &str, props: Value, taken: &mut HashSet<String>) -> Value {
    let mut p = Map::new();
    p.insert("id".into(), json!(new_id(ty, taken)));
    if let Value::Object(o) = props {
        p.extend(o);
    }
    json!({ "type": ty, "props": p })
}

fn content(data: &Value) -> &[Value] {
    data["content"].as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn content_mut(data: &mut Value) -> &mut Vec<Value> {
    data["content"].as_array_mut().expect("content is a list")
}

fn ty(b: &Value) -> &str {
    b["type"].as_str().unwrap_or_default()
}

/// mainHref(): the page's form anchor, else the first button's link.
pub fn main_href(data: &Value) -> String {
    let c = content(data);
    if let Some(form) = c.iter().find(|b| ty(b) == "LeadForm") {
        let anchor = trim(st(&form["props"]["anchor"]));
        if !anchor.is_empty() {
            return format!("#{anchor}");
        }
    }
    let h = c.iter().find(|b| ty(b) == "Hero").map(|h| trim(st(&h["props"]["primaryHref"])).to_string()).unwrap_or_default();
    if !h.is_empty() && is_safe_href(&h) {
        h
    } else {
        "#contact".into()
    }
}

/// pageButtons(): hero buttons and call-to-action blocks, as (label, href).
pub fn page_buttons(data: &Value) -> Vec<(String, String)> {
    let mut out = vec![];
    for b in content(data) {
        let p = &b["props"];
        let t = |k: &str| trim(st(&p[k])).to_string();
        if ty(b) == "Hero" {
            if !t("primaryLabel").is_empty() {
                out.push((t("primaryLabel"), t("primaryHref")));
            }
            if !t("secondaryLabel").is_empty() {
                out.push((t("secondaryLabel"), t("secondaryHref")));
            }
        }
        if ty(b) == "CallToAction" && !t("buttonLabel").is_empty() {
            out.push((t("buttonLabel"), t("buttonHref")));
        }
    }
    out
}

fn distinct(xs: &[(String, String)]) -> usize {
    xs.iter().map(|(l, h)| format!("{}|{h}", l.to_lowercase())).collect::<HashSet<_>>().len()
}

/// The index after the last Features or Hero block (0 when there's neither).
fn after_features_or_hero(data: &Value) -> usize {
    let types: Vec<&str> = content(data).iter().map(ty).collect();
    let last = |t: &str| types.iter().rposition(|x| *x == t).map(|i| i as i64).unwrap_or(-1);
    (last("Features").max(last("Hero")) + 1) as usize
}

pub fn apply_cta(input: &Value, c: &Value) -> Transformed {
    let mut data = input.clone();
    let mut taken = all_ids(&data);
    let before = page_buttons(&data);
    let mut changes: Vec<String> = vec![];
    let (label, href, heading) = (st(&c["label"]).to_string(), st(&c["href"]).to_string(), st(&c["heading"]).to_string());
    let mut heroes = 0;
    for b in content_mut(&mut data).iter_mut() {
        if ty(b) == "Hero" {
            heroes += 1;
            let p = &mut b["props"];
            p["primaryLabel"] = json!(label);
            p["primaryHref"] = json!(href);
            let second = trim(st(&p["secondaryLabel"])).to_string();
            if !second.is_empty() {
                changes.push(format!("removed the second button “{second}”"));
            }
            p["secondaryLabel"] = json!("");
            p["secondaryHref"] = json!("");
        }
        if ty(b) == "CallToAction" {
            b["props"]["buttonLabel"] = json!(label);
            b["props"]["buttonHref"] = json!(href);
        }
    }
    if heroes == 0 {
        let blk = block("CallToAction", json!({ "anchor": "", "heading": heading, "body": "", "buttonLabel": label, "buttonHref": href, "tone": "light" }), &mut taken);
        content_mut(&mut data).insert(0, blk);
        changes.push("added the button at the top".into());
    }
    let ends_with_action = content(&data).last().is_some_and(|last| ty(last) == "CallToAction" || (ty(last) == "LeadForm" && href == format!("#{}", trim(st(&last["props"]["anchor"])))));
    if !ends_with_action {
        let blk = block("CallToAction", json!({ "anchor": "", "heading": heading, "body": "", "buttonLabel": label, "buttonHref": href, "tone": "accent" }), &mut taken);
        content_mut(&mut data).push(blk);
        changes.push("repeated the button at the end".into());
    }
    let b = distinct(&before);
    if b > 1 {
        changes.insert(0, format!("{b} different buttons become one: “{label}”"));
    } else if b == 1 && (before[0].0 != label || before[0].1 != href) {
        changes.insert(0, format!("the button now says “{label}”"));
    }
    let changed = data != *input;
    Transformed { data, changes: if changed { changes } else { vec![] }, changed }
}

pub fn apply_tiers(input: &Value, c: &Value) -> Transformed {
    let mut data = input.clone();
    let tiers = c["tiers"].as_array().cloned().unwrap_or_default();
    if tiers.is_empty() {
        return Transformed { data, changes: vec![], changed: false };
    }
    let mut taken = all_ids(&data);
    let href = main_href(&data);
    let highlight = c["highlight"].as_f64().unwrap_or(-1.0);
    let plans: Vec<Value> = tiers
        .iter()
        .take(4)
        .enumerate()
        .map(|(i, t)| {
            let name = st(&t["name"]);
            let includes: Vec<&str> = t["includes"].as_array().map(|a| a.iter().map(st).collect()).unwrap_or_default();
            json!({ "name": name, "price": t["price"], "period": t["period"], "description": "", "features": includes.join("\n"), "ctaLabel": slice(&format!("Choose {name}"), 60), "ctaHref": href, "highlighted": i as f64 == highlight })
        })
        .collect();
    let names = plans.iter().map(|p| st(&p["name"]).to_string()).collect::<Vec<_>>().join(", ");
    let heading = st(&c["heading"]).to_string();
    let n = plans.len();
    if let Some(existing) = content_mut(&mut data).iter_mut().find(|b| ty(b) == "Pricing") {
        existing["props"]["plans"] = json!(plans);
        if !heading.is_empty() {
            existing["props"]["heading"] = json!(heading);
        }
        return Transformed { data, changes: vec![format!("the pricing section now shows {n} tiers: {names}")], changed: true };
    }
    let at = after_features_or_hero(&data);
    let blk = block("Pricing", json!({ "anchor": "pricing", "heading": if heading.is_empty() { "Packages".to_string() } else { heading }, "intro": "", "tone": "light", "plans": plans }), &mut taken);
    content_mut(&mut data).insert(at, blk);
    Transformed { data, changes: vec![format!("added {n} tiers side by side: {names}")], changed: true }
}

pub fn apply_form(input: &Value, c: &Value) -> Transformed {
    let mut data = input.clone();
    let mut changes = vec![];
    let keep_name = c["keepName"] == json!(true);
    let keep_phone = c["keepPhone"] == json!(true);
    let keep_message = c["keepMessage"] == json!(true);
    let reply = st(&c["replyTime"]).to_string();
    let count = |p: &Value| 1 + ["showName", "showPhone", "showMessage"].iter().filter(|k| p[**k] == json!(true)).count();
    for f in content_mut(&mut data).iter_mut().filter(|b| ty(b) == "LeadForm") {
        let p = &mut f["props"];
        let before = count(p);
        p["showName"] = json!(keep_name);
        p["showPhone"] = json!(keep_phone);
        p["showMessage"] = json!(keep_message);
        let after = count(p);
        if before != after {
            let heading = st(&p["heading"]);
            changes.push(format!("the form “{}” goes from {before} fields to {after}", if heading.is_empty() { "Get in touch" } else { heading }));
        }
        if !reply.is_empty() {
            let msg = slice(&format!("Thanks, we'll reply {reply}."), 300);
            if p["successMessage"] != json!(msg) {
                p["successMessage"] = json!(msg);
                changes.push(format!("the thank-you message says you'll reply {reply}"));
            }
        }
        if keep_phone && !st(&p["intro"]).to_lowercase().contains("phone") {
            p["intro"] = json!(trim(&format!("{} We only use your phone number to reply to you.", trim(st(&p["intro"])))));
            changes.push("it explains why you ask for a phone number".into());
        }
    }
    let changed = !changes.is_empty();
    Transformed { data, changes, changed }
}

fn same(a: &str, b: &str) -> bool {
    let x = trim(&a.to_lowercase()).to_string();
    let y = trim(&b.to_lowercase()).to_string();
    !x.is_empty() && !y.is_empty() && (x == y || x.contains(&y) || y.contains(&x))
}

pub fn apply_prices(input: &Value, c: &Value) -> Transformed {
    let mut data = input.clone();
    let items = c["items"].as_array().cloned().unwrap_or_default();
    if items.is_empty() {
        return Transformed { data, changes: vec![], changed: false };
    }
    let mut taken = all_ids(&data);
    let mut placed: HashSet<String> = HashSet::new();
    let mut changes = vec![];
    for b in content_mut(&mut data).iter_mut() {
        let t = ty(b).to_string();
        if t == "Features" {
            if let Some(list) = b["props"]["items"].as_array_mut() {
                for item in list.iter_mut() {
                    let title = st(&item["title"]).to_string();
                    let Some(p) = items.iter().find(|x| same(st(&x["name"]), &title)) else { continue };
                    let pname = st(&p["name"]).to_string();
                    if placed.contains(&pname) {
                        continue;
                    }
                    placed.insert(pname);
                    let price = st(&p["price"]);
                    let body = st(&item["body"]).to_string();
                    if !body.contains(price) {
                        item["body"] = json!(trim(&format!("{} {price}.", trim(&body))));
                        changes.push(format!("“{title}” shows {price}"));
                    }
                }
            }
        }
        if t == "Pricing" {
            if let Some(plans) = b["props"]["plans"].as_array_mut() {
                for plan in plans.iter_mut() {
                    let name = st(&plan["name"]).to_string();
                    let Some(p) = items.iter().find(|x| same(st(&x["name"]), &name)) else { continue };
                    let pname = st(&p["name"]).to_string();
                    if placed.contains(&pname) {
                        continue;
                    }
                    placed.insert(pname);
                    if plan["price"] != p["price"] {
                        plan["price"] = p["price"].clone();
                        changes.push(format!("the “{name}” plan shows {}", st(&p["price"])));
                    }
                }
            }
        }
    }
    let rest: Vec<&Value> = items.iter().filter(|x| !placed.contains(st(&x["name"]))).take(4).collect();
    if !rest.is_empty() {
        let href = main_href(&data);
        let plans: Vec<Value> = rest.iter().map(|p| json!({ "name": p["name"], "price": p["price"], "period": "", "description": p["note"], "features": "", "ctaLabel": "Ask about this", "ctaHref": href, "highlighted": false })).collect();
        let n = plans.len();
        let fits = content(&data).iter().position(|b| ty(b) == "Pricing" && b["props"]["plans"].as_array().is_some_and(|a| a.len() + n <= 4));
        match fits {
            Some(i) => content_mut(&mut data)[i]["props"]["plans"].as_array_mut().unwrap().extend(plans),
            None => {
                let at = after_features_or_hero(&data);
                let blk = block("Pricing", json!({ "anchor": "pricing", "heading": "Prices", "intro": "Starting prices. Ask us for a quote for anything else.", "tone": "light", "plans": plans }), &mut taken);
                content_mut(&mut data).insert(at, blk);
            }
        }
        changes.push(format!("added starting prices for {}", rest.iter().map(|p| st(&p["name"]).to_string()).collect::<Vec<_>>().join(", ")));
    }
    let changed = !changes.is_empty();
    Transformed { data, changes, changed }
}

const PLACEHOLDER_QUOTES: &[&str] = &["They were brilliant from start to finish.", "Quick to reply, turned up on time and did a great job. We'll be using them again."];
const PLACEHOLDER_NAMES: &[&str] = &["customer name", "a happy customer", ""];

pub fn apply_quotes(input: &Value, c: &Value) -> Transformed {
    let mut data = input.clone();
    let quotes = c["quotes"].as_array().cloned().unwrap_or_default();
    if c["permission"] != json!(true) || quotes.is_empty() {
        return Transformed { data, changes: vec![], changed: false };
    }
    let mut taken = all_ids(&data);
    let mut queue: std::collections::VecDeque<Value> = quotes.into_iter().take(3).collect();
    let mut replaced = 0;
    for b in content_mut(&mut data).iter_mut() {
        if ty(b) != "Testimonial" || queue.is_empty() {
            continue;
        }
        let p = &mut b["props"];
        if PLACEHOLDER_QUOTES.contains(&trim(st(&p["quote"]))) || PLACEHOLDER_NAMES.contains(&trim(st(&p["name"])).to_lowercase().as_str()) {
            let q = queue.pop_front().unwrap();
            p["quote"] = q["text"].clone();
            p["name"] = q["name"].clone();
            p["role"] = q["role"].clone();
            replaced += 1;
        }
    }
    let types: Vec<String> = content(&data).iter().map(|b| ty(b).to_string()).collect();
    let mut at = types.iter().position(|t| t == "Pricing");
    if at.is_none() {
        at = types.iter().position(|t| t == "LeadForm");
    }
    if at.is_none() {
        at = types.iter().rposition(|t| t == "CallToAction");
    }
    let at = at.unwrap_or(types.len());
    let added: Vec<Value> = queue.iter().map(|q| block("Testimonial", json!({ "quote": q["text"], "name": q["name"], "role": q["role"], "avatarUrl": "", "tone": "muted" }), &mut taken)).collect();
    let n_added = added.len();
    let c_ = content_mut(&mut data);
    for (i, b) in added.into_iter().enumerate() {
        c_.insert(at + i, b);
    }
    let mut changes = vec![];
    if replaced > 0 {
        changes.push(format!("replaced {replaced} sample {} with real ones", if replaced == 1 { "quote" } else { "quotes" }));
    }
    if n_added > 0 {
        let where_ = if at < types.len() {
            match types[at].as_str() {
                "Pricing" => "the prices",
                "LeadForm" => "the form",
                "CallToAction" => "the last button",
                _ => "undefined",
            }
        } else {
            "the end"
        };
        changes.push(format!("added {n_added} {} just before {where_}", if n_added == 1 { "quote" } else { "quotes" }));
    }
    let changed = !changes.is_empty();
    Transformed { data, changes, changed }
}

/// applyChange().
pub fn apply_change(data: &Value, c: &Value) -> Transformed {
    match c["kind"].as_str().unwrap_or_default() {
        "tiers" => apply_tiers(data, c),
        "form" => apply_form(data, c),
        "price" => apply_prices(data, c),
        "quotes" => apply_quotes(data, c),
        _ => apply_cta(data, c),
    }
}

/// asPuck(): a stored document in the shape transforms expect, or None.
pub fn as_puck(v: &Value) -> Option<&Value> {
    let d = v.as_object()?;
    (d.get("content").is_some_and(Value::is_array) && d.get("root").is_some_and(|r| r.is_object() || r.is_array())).then_some(v)
}

/// quoteName(): "Ann Lee" -> "Ann L.".
pub fn quote_name(author: Option<&str>) -> String {
    let cleaned = clean_str(author.unwrap_or_default(), 80);
    let parts: Vec<&str> = cleaned.split(' ').filter(|s| !s.is_empty()).collect();
    match parts.len() {
        0 => "A customer".into(),
        1 => parts[0].into(),
        n => {
            let initial: String = parts[n - 1].encode_utf16().take(1).collect::<Vec<u16>>().iter().map(|u| char::from_u32(*u as u32).unwrap_or('?')).collect();
            format!("{} {}.", parts[0], initial.to_uppercase())
        }
    }
}

/// quoteRole().
pub fn quote_role(source: &str) -> &'static str {
    match source {
        "review" => "Review",
        "survey" | "livoform" => "Survey",
        "social" => "On social media",
        _ => "Customer",
    }
}
