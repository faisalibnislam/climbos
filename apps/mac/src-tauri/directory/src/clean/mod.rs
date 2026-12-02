//! The clean-up rules of packages/leads/src/clean (and countryCode from
//! packages/leads/src/directory.ts) in Rust, for the Mac import's lookup
//! tables. The TypeScript stays the reference: data.rs holds its word lists
//! and patterns (scripts/clean-data.mjs writes it), and clean-parity.test.ts
//! runs the same values through both and expects the same answers.
//!
//!   dir.clean.run {fn, values: [string|null...], role?}  → one result per value, shaped as the TypeScript function's
//!   dir.fill_lookups {conn, table, plan}                → the lookup rows for a chunk's new values (normalise.ts)

use serde_json::{json, Value};

pub mod companies;
mod data;
pub mod industries;
pub mod js;
pub(crate) mod lookups;
pub mod names;
pub mod places;
pub mod sizes;
pub mod tables;
pub mod text;
pub mod titles;

use names::Role;

/// The rules that changed a value, in the order they first did (the TypeScript's Set order).
#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub struct Fixes(pub Vec<&'static str>);

impl Fixes {
    pub fn add(&mut self, f: &'static str) {
        if !self.0.contains(&f) {
            self.0.push(f);
        }
    }

    pub fn has(&self, f: &str) -> bool {
        self.0.contains(&f)
    }
}

pub fn handle(op: &str, p: &Value) -> Result<Value, String> {
    match op {
        "fill_lookups" => lookups::fill(p),
        "clean.run" => run(p),
        _ => Err(format!("The app doesn't know dir.{op}.")),
    }
}

fn run(p: &Value) -> Result<Value, String> {
    let f = p.get("fn").and_then(Value::as_str).ok_or("dir.clean.run needs fn.")?;
    let role = match p.get("role").and_then(Value::as_str) {
        None => Role::Full,
        Some(r) => Role::parse(r).ok_or_else(|| format!("Unknown name role {r:?}."))?,
    };
    let values = p.get("values").and_then(Value::as_array).ok_or("dir.clean.run needs values.")?;
    values.iter().map(|v| apply(f, v.as_str(), role)).collect::<Result<Vec<_>, _>>().map(Value::Array)
}

/// One TypeScript function's result for one value, as JSON (undefined as null).
pub fn apply(f: &str, v: Option<&str>, role: Role) -> Result<Value, String> {
    Ok(match f {
        "countryCode" => json!(places::country_code(v)),
        "standardIndustry" => match industries::standard_industry(v) {
            Some((name, group)) => json!({ "name": name, "group": group }),
            None => Value::Null,
        },
        "parseEmployees" => size_json(sizes::parse_employees(v)),
        "parseRevenue" => size_json(sizes::parse_revenue(v)),
        "matchKey" => json!(text::match_key(v)),
        "companyKey" => json!(companies::company_key(v)),
        "seniorityOfTitle" => json!(v.and_then(titles::seniority_of_title)),
        "departmentOfTitle" => json!(v.and_then(titles::department_of_title)),
        "nameNeedsWorkSql" => json!(v.map(names::name_needs_work_sql)),
        // The rest take a string (the import never sends them null).
        _ => {
            let Some(v) = v else { return Ok(Value::Null) };
            match f {
                "cleanState" => {
                    let s = places::clean_state(v);
                    json!({ "state": s.state, "country": s.country, "fixes": s.fixes.0 })
                }
                "cleanCity" => {
                    let s = places::clean_city(v);
                    json!({ "city": s.city, "fixes": s.fixes.0 })
                }
                "cleanPersonName" => {
                    let n = names::clean_person_name(v, role);
                    json!({ "value": n.value, "honorific": n.honorific, "suffix": n.suffix, "fixes": n.fixes.0 })
                }
                "cleanTitle" => {
                    let t = titles::clean_title(v);
                    json!({ "title": t.title, "seniority": t.seniority, "department": t.department, "fixes": t.fixes.0 })
                }
                "cleanCompanyName" => {
                    let c = companies::clean_company_name(v);
                    json!({ "name": c.name, "key": c.key, "fixes": c.fixes.0 })
                }
                "stateCode" => match places::state_code(v) {
                    Some(s) => json!({ "code": s.code, "country": s.country }),
                    None => Value::Null,
                },
                "fixMojibake" => json!(text::fix_mojibake(v)),
                "repairText" => {
                    let (text, changed) = text::repair_text(v);
                    json!({ "text": text, "changed": changed })
                }
                _ => return Err(format!("dir.clean.run doesn't know {f:?}.")),
            }
        }
    })
}

/// A JSON number as JavaScript writes it: whole numbers without a fraction.
fn num(x: f64) -> Value {
    if x.fract() == 0.0 && x.abs() < 9e15 {
        json!(x as i64)
    } else {
        json!(x)
    }
}

fn size_json(s: Option<sizes::Size>) -> Value {
    match s {
        Some(s) => json!({ "min": num(s.min), "max": s.max.map(num), "point": num(s.point), "band": s.band }),
        None => Value::Null,
    }
}
