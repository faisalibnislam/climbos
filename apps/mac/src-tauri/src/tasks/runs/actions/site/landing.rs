//! packages/runs/src/site/landing.ts: links inside a climbOS landing page (every block prop whose name ends in "Href"
//! or "Url") and replacing them without touching anything else. Keys are read in the JSON's order (the database's
//! jsonb order, as the window reads them).

use serde_json::{Map, Value};

fn link_prop(k: &str) -> bool {
    let l = k.to_lowercase();
    l.ends_with("href") || l.ends_with("url")
}

fn http(v: &str) -> bool {
    let t = v.trim().to_lowercase();
    t.starts_with("http://") || t.starts_with("https://")
}

/// landingLinks(): every http(s) link in the document, as (prop, value).
pub fn landing_links(data: &Value) -> Vec<(String, String)> {
    fn visit(node: &Value, depth: usize, out: &mut Vec<(String, String)>) {
        if depth > 12 {
            return;
        }
        match node {
            Value::Array(a) => a.iter().for_each(|n| visit(n, depth + 1, out)),
            Value::Object(o) => {
                for (k, v) in o {
                    match v {
                        Value::String(t) if link_prop(k) && http(t) => out.push((k.clone(), t.trim().to_string())),
                        Value::Object(_) | Value::Array(_) => visit(v, depth + 1, out),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = vec![];
    visit(data, 0, &mut out);
    out
}

/// replaceLinks(): a copy with each link in `swap` replaced (exact match), and how many props changed.
pub fn replace_links(data: &Value, swap: &[(String, String)]) -> (Value, usize) {
    fn walk(node: &Value, depth: usize, swap: &[(String, String)], changed: &mut usize) -> Value {
        if depth > 12 {
            return node.clone();
        }
        match node {
            Value::Array(a) => Value::Array(a.iter().map(|n| walk(n, depth + 1, swap, changed)).collect()),
            Value::Object(o) => {
                let mut out = Map::new();
                for (k, v) in o {
                    let hit = match v {
                        Value::String(t) if link_prop(k) => swap.iter().find(|(from, _)| from == t.trim()).map(|(_, to)| to.clone()),
                        _ => None,
                    };
                    match hit {
                        Some(to) => {
                            out.insert(k.clone(), Value::String(to));
                            *changed += 1;
                        }
                        None => {
                            out.insert(k.clone(), walk(v, depth + 1, swap, changed));
                        }
                    }
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }
    let mut changed = 0;
    let v = walk(data, 0, swap, &mut changed);
    (v, changed)
}
