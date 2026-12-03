//! packages/runs/src/actions/leads.ts: Find, keep the best fits as a list, enrich, add to the pipeline, import a CSV,
//! merge duplicates, tag by relationship, and start from picked companies. They reuse the lead search,
//! add_companies, lists, enrichment, scoring, import and merge through RunServices.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::api::BoxFuture;
use crate::tasks::intel::fit::{score_lead, Exclusions, IndustryTarget, ScoreInput, ScoreProfile};
use crate::tasks::js::locale_compare;
use crate::tasks::runs::schemas::{self as sc, limits as L, obj, plural, quoted};
use crate::tasks::runs::types::{ActionCtx, ActionDef, ActionResult, Estimate, NewItem, OnProgress, StepResult};

// ---------------------------------------------------------------- shared helpers

/// companyKey(): the same business found twice (two searches, two sources) gets one key.
pub fn company_key(c: &Value) -> String {
    if let Some(d) = c.get("domain").and_then(Value::as_str).filter(|d| !d.is_empty()) {
        let d = d.to_lowercase();
        return format!("d:{}", d.strip_prefix("www.").unwrap_or(&d));
    }
    let name = c.get("name").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    let mut out = String::new();
    let mut gap = false;
    for ch in name.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
            gap = false;
        } else if !gap {
            out.push(' ');
            gap = true;
        }
    }
    let city = c.get("city").and_then(Value::as_str).unwrap_or_default().to_lowercase();
    format!("n:{}|{}", out.trim(), sc::trim(&city))
}

fn strings_of(v: Option<&Value>) -> Vec<String> {
    sc::strings(v)
}

/// A ScoreProfile from its TypeScript JSON (what leads.scoreProfile answers).
pub fn profile_from_json(v: &Value) -> ScoreProfile {
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    let exclusions = v.get("exclusions").filter(|e| e.is_object()).map(|e| Exclusions {
        industries: sc::arr(e, "industries").iter().map(|i| IndustryTarget { raw: sc::s(i, "raw").to_string(), std: sc::opt(i, "std").map(String::from) }).collect(),
        companies: strings_of(e.get("companies")),
        regions: strings_of(e.get("regions")),
        sizes: strings_of(e.get("sizes")),
    });
    ScoreProfile {
        categories: strings_of(v.get("categories")),
        locations: strings_of(v.get("locations")),
        tech: strings_of(v.get("tech")),
        min_people: num("minPeople"),
        max_people: num("maxPeople"),
        lookalike: sc::b(v, "lookalike"),
        size_bands: strings_of(v.get("sizeBands")),
        tech_lacks: strings_of(v.get("techLacks")),
        exclusions,
    }
}

/// A ScoreProfile as the TypeScript's JSON.
pub fn profile_to_json(p: &ScoreProfile) -> Value {
    let mut v = json!({ "categories": p.categories, "locations": p.locations, "tech": p.tech, "minPeople": p.min_people, "maxPeople": p.max_people, "lookalike": p.lookalike, "sizeBands": p.size_bands, "techLacks": p.tech_lacks });
    if let Some(e) = &p.exclusions {
        v["exclusions"] = json!({
            "industries": e.industries.iter().map(|i| json!({ "raw": i.raw, "std": i.std, "group": Value::Null })).collect::<Vec<_>>(),
            "companies": e.companies, "regions": e.regions, "sizes": e.sizes,
        });
    }
    v
}

/// preScore(): fit before a company is saved, with the run's kinds and places as targets; -1 when the profile
/// excludes it.
pub fn pre_score(c: &Value, profile: &ScoreProfile, kinds: &[String], places: &[String]) -> f64 {
    let mut merged = profile.clone();
    merged.categories.extend(kinds.iter().cloned());
    merged.locations.extend(places.iter().cloned());
    let o = |k: &str| c.get(k).and_then(Value::as_str).map(String::from);
    let input = ScoreInput {
        category: o("category"),
        city: o("city"),
        country: o("country"),
        address: o("address"),
        website: o("website"),
        email: o("email"),
        phone: o("phone"),
        name: o("name"),
        domain: o("domain"),
        ..Default::default()
    };
    let s = score_lead(&input, &merged);
    if s.excluded.is_some() {
        -1.0
    } else {
        s.score
    }
}

/// @climbos/leads/intent priorityScore(): fit x intent on 0..100 (a missing fit counts as neutral).
pub fn priority_score(signal: Option<f64>, fit: Option<f64>) -> f64 {
    let clamp01 = |x: f64| x.clamp(0.0, 1.0);
    let fit = match fit {
        Some(f) if f.is_finite() => clamp01(f / 100.0),
        _ => 0.5,
    };
    sc::js_round(100.0 * (0.55 * clamp01(signal.unwrap_or(0.0)) + 0.45 * fit))
}

fn ids_of(v: &Value, key: &str) -> Vec<String> {
    sc::strings(v.get(key))
}

fn s_of(v: &Value, key: &str) -> String {
    sc::s(v, key).to_string()
}

fn nf(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn rows_of(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn progress_fn(ctx: &ActionCtx, f: impl Fn(&Value) -> (String, f64) + Send + Sync + 'static) -> OnProgress {
    let ctx = ctx.clone();
    std::sync::Arc::new(move |v: Value| {
        let (d, p) = f(&v);
        ctx.progress(&d, Some(p));
    })
}

// ---------------------------------------------------------------- leads.find

fn find_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("kinds", sc::phrases(o.get("kinds"), L::KINDS, 60)),
            ("places", sc::phrases(o.get("places"), L::PLACES, 120)),
            ("perSearch", sc::count(o.get("perSearch"), 5.0, L::PER_SEARCH, 30.0)),
            ("max", sc::count(o.get("max"), 1.0, L::FOUND, 150.0)),
            ("onlyNew", sc::flag(o.get("onlyNew"), false)),
        ])
    })
}

fn find_estimate(p: &Value) -> Estimate {
    let kinds = ids_of(p, "kinds");
    let places = ids_of(p, "places");
    let searches = (kinds.len() * places.len()) as f64;
    let about = nf(p, "max").min(searches * nf(p, "perSearch"));
    let text = if searches > 0.0 {
        format!("Search Find for {} in {} (about {} businesses{})", quoted(&kinds), sc::joined(&places), about, if sc::b(p, "onlyNew") { " not already in your leads" } else { "" })
    } else {
        "Search Find for the kinds of business you serve".into()
    };
    Estimate::new(0.0, 0.0, searches.max(1.0) * L::SECONDS_SEARCH, text).counts(json!({ "searches": sc::num(searches), "found": sc::num(about) }))
}

fn reach(c: &Value) -> i32 {
    ["website", "email", "phone"].iter().filter(|k| c.get(**k).and_then(Value::as_str).is_some_and(|s| !s.is_empty())).count() as i32
}

fn find_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let kinds = ids_of(&p, "kinds");
        let places = ids_of(&p, "places");
        if kinds.is_empty() || places.is_empty() {
            return Err("Pick at least one kind of business and one place.".into());
        }
        let profile = profile_from_json(&ctx.call("leads.scoreProfile", vec![]).await?);
        let mut seen: Vec<(String, Value, f64)> = vec![];
        let mut notices: Vec<String> = vec![];
        let total = (kinds.len() * places.len()) as f64;
        let mut n = 0.0;
        for place in &places {
            for category in &kinds {
                if ctx.aborted() {
                    break;
                }
                let pct = n / total * 100.0;
                ctx.progress(&format!("{category} in {place}"), Some(pct));
                let label = format!("{category} in {place}");
                let on = progress_fn(&ctx, move |d| (format!("{label}: {}", d.as_str().unwrap_or_default()), pct));
                let found = ctx.call_p("leads.search", vec![json!({ "category": category, "place": place, "limit": p["perSearch"] })], on).await?;
                if let Some(nt) = found.get("notice").and_then(Value::as_str) {
                    notices.push(nt.to_string());
                }
                for company in sc::arr(&found, "companies") {
                    let key = company_key(company);
                    if !seen.iter().any(|(k, _, _)| *k == key) {
                        let score = pre_score(company, &profile, &kinds, &places);
                        seen.push((key, company.clone(), score));
                    }
                }
                n += 1.0;
            }
        }
        let mut candidates: Vec<(Value, f64)> = seen.into_iter().map(|(_, c, s)| (c, s)).collect();
        let only_new = sc::b(&p, "onlyNew");
        if only_new && !candidates.is_empty() {
            let cands: Vec<Value> = candidates.iter().map(|(c, _)| json!({ "domain": c.get("domain").cloned().unwrap_or(Value::Null), "name": c["name"] })).collect();
            let known = ctx.call("leads.existing", vec![json!(cands)]).await?;
            let known: Vec<bool> = rows_of(&known).iter().map(|x| x.as_bool().unwrap_or(false)).collect();
            candidates = candidates.into_iter().enumerate().filter(|(i, _)| !known.get(*i).copied().unwrap_or(false)).map(|(_, c)| c).collect();
        }
        let flagged = |c: &Value| c.get("prospectFlag").is_some_and(|f| !f.is_null() && f != &json!(false) && f != &json!(""));
        let skipped = candidates.iter().filter(|(c, _)| flagged(c)).count();
        candidates.retain(|(c, _)| !flagged(c));
        let excluded = candidates.iter().filter(|(_, s)| *s < 0.0).count();
        candidates.retain(|(_, s)| *s >= 0.0);
        candidates.sort_by(|(a, sa), (b, sb)| {
            sb.partial_cmp(sa).unwrap_or(std::cmp::Ordering::Equal).then_with(|| reach(b).cmp(&reach(a))).then_with(|| locale_compare(sc::s(a, "name"), sc::s(b, "name")))
        });
        candidates.truncate(nf(&p, "max") as usize);
        let mut uniq: Vec<String> = vec![];
        for x in notices {
            if !uniq.contains(&x) {
                uniq.push(x);
            }
        }
        uniq.truncate(3);
        let count = candidates.len() as f64;
        let mut summary = format!("Found {}{} in {}.", plural(count, "business", "businesses"), if only_new { " not already in your leads" } else { "" }, plural(n, "search", "searches"));
        if skipped > 0 {
            summary.push_str(&format!(" Left out {}.", plural(skipped as f64, "chain branch or public body", "chain branches and public bodies")));
        }
        if excluded > 0 {
            summary.push_str(&format!(" Left out {} your business profile excludes.", plural(excluded as f64, "business", "businesses")));
        }
        let cands: Vec<Value> = candidates.into_iter().map(|(c, s)| json!({ "company": c, "score": sc::num(s) })).collect();
        Ok(ActionResult::new(json!({ "candidates": cands, "searches": sc::num(n), "notices": uniq }), summary))
    })
}

// ---------------------------------------------------------------- leads.save

fn save_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "find")), ("keep", sc::count(o.get("keep"), 1.0, L::KEEP, 50.0)), ("listName", sc::line(o.get("listName"), L::NAME, "Prospects"))]))
}

fn save_estimate(p: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE, format!("Keep the {} best fits as list “{}”", nf(p, "keep"), sc::s(p, "listName")))
}

fn save_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let list_name = s_of(&p, "listName");
        let kept: Vec<Value> = sc::arr(&prev, "candidates").iter().take(nf(&p, "keep") as usize).cloned().collect();
        if kept.is_empty() {
            return Ok(ActionResult::new(json!({ "companyIds": [], "listId": null, "listName": list_name, "added": 0 }), "Nothing to keep: the searches found no businesses."));
        }
        ctx.progress(&format!("saving {} companies", kept.len()), Some(20.0));
        let companies: Vec<Value> = kept.iter().map(|c| c["company"].clone()).collect();
        let saved = ctx.call("leads.addCompanies", vec![json!(companies)]).await?;
        let saved: Vec<Value> = rows_of(&saved).to_vec();
        let mut created = 0.0;
        for (i, s) in saved.iter().enumerate() {
            if !sc::b(s, "created") {
                continue;
            }
            created += 1.0;
            let id = s_of(s, "id");
            ctx.record(NewItem::new("company", &id, sc::s(&kept[i]["company"], "name")).link(format!("leads/companies/{id}"))).await?;
        }
        let mut ids: Vec<String> = vec![];
        for s in &saved {
            if let Some(id) = s.get("id").and_then(Value::as_str) {
                if !ids.iter().any(|x| x == id) {
                    ids.push(id.to_string());
                }
            }
        }
        let list = ctx.call("leads.list", vec![json!(list_name)]).await?;
        let list_id = s_of(&list, "id");
        let list_created = sc::b(&list, "created");
        if list_created {
            ctx.record(NewItem::new("list", &list_id, &list_name).link(format!("leads/companies?list={list_id}"))).await?;
        }
        let added = ctx.call("leads.addToList", vec![json!(list_id), json!(ids)]).await?;
        if !list_created {
            for id in sc::strings(Some(&added)) {
                ctx.record(NewItem::new("list_member", format!("{list_id}:{id}"), format!("Added to “{list_name}”"))).await?;
            }
        }
        let summary = format!("Saved {} as “{list_name}” ({created} new to your leads).", plural(ids.len() as f64, "company", "companies"));
        Ok(ActionResult::new(json!({ "companyIds": ids, "listId": list_id, "listName": list_name, "added": sc::num(created) }), summary))
    })
}

// ---------------------------------------------------------------- leads.enrich

fn enrich_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "save")), ("top", sc::count(o.get("top"), 0.0, L::ENRICH, 50.0)), ("onlyMissing", sc::flag(o.get("onlyMissing"), false))]))
}

fn enrich_estimate(p: &Value) -> Estimate {
    let top = nf(p, "top");
    let text = if top > 0.0 {
        if sc::b(p, "onlyMissing") {
            format!("Enrich up to {top} companies that are missing details")
        } else {
            format!("Enrich the top {top}")
        }
    } else {
        "Skip enrichment".into()
    };
    Estimate::new(0.0, 0.0, (top / L::SECONDS_ENRICH_PARALLEL).ceil() * L::SECONDS_ENRICH_EACH, text).counts(json!({ "companies": sc::num(top) }))
}

fn enrich_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let company_ids = ids_of(&prev, "companyIds");
        let top = nf(&p, "top") as usize;
        if top == 0 || company_ids.is_empty() {
            return Ok(ActionResult::new(json!({ "companyIds": company_ids }), "No companies to enrich."));
        }
        let mut pick = company_ids.clone();
        if sc::b(&p, "onlyMissing") {
            let rows = ctx.call("leads.companies", vec![json!(company_ids)]).await?;
            let has = |r: &Value, k: &str| r.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
            let want: Vec<String> = rows_of(&rows).iter().filter(|c| !sc::b(c, "enriched") && (has(c, "website") || has(c, "domain"))).map(|c| s_of(c, "id")).collect();
            pick.retain(|id| want.contains(id));
        }
        pick.truncate(top);
        if pick.is_empty() {
            return Ok(ActionResult::new(json!({ "companyIds": company_ids }), "Every company already has its details."));
        }
        let on = progress_fn(&ctx, |v| {
            let done = v.get(0).and_then(Value::as_f64).unwrap_or(0.0);
            let total = v.get(1).and_then(Value::as_f64).unwrap_or(0.0);
            (format!("{done} of {total} done"), done / total.max(1.0) * 90.0)
        });
        let r = ctx.call_p("leads.enrich", vec![json!(pick)], on).await?;
        ctx.progress("re-scoring", Some(95.0));
        ctx.call("leads.rescore", vec![json!(pick)]).await?;
        let rows = ctx.call("leads.companies", vec![json!(company_ids)]).await?;
        let mut score: HashMap<String, f64> = HashMap::new();
        for c in rows_of(&rows) {
            let fit = c.get("fitScore").and_then(Value::as_f64);
            let intent = c.get("intentScore").and_then(Value::as_f64);
            let s = if fit.is_none() && intent.is_none() { -1.0 } else { priority_score(intent.map(|i| i / 100.0), fit) };
            score.insert(s_of(c, "id"), s);
        }
        let mut ranked = company_ids.clone();
        ranked.sort_by(|a, b| {
            let (sa, sb) = (score.get(a).copied().unwrap_or(-1.0), score.get(b).copied().unwrap_or(-1.0));
            sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
        });
        let (done, failed, skipped) = (nf(&r, "done"), nf(&r, "failed"), nf(&r, "skipped"));
        let mut summary = format!("Enriched {}", plural(done, "company", "companies"));
        if failed > 0.0 {
            summary.push_str(&format!("; {failed} couldn't be read"));
        }
        if skipped > 0.0 {
            summary.push_str(&format!("; {skipped} left for later"));
        }
        summary.push('.');
        Ok(ActionResult::new(json!({ "companyIds": ranked }), summary))
    })
}

// ---------------------------------------------------------------- leads.pipeline

fn pipeline_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "enrich")), ("top", sc::count(o.get("top"), 0.0, L::PIPELINE, 20.0))]))
}

fn pipeline_estimate(p: &Value) -> Estimate {
    let top = nf(p, "top");
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE, if top > 0.0 { format!("Add the top {top} to the pipeline") } else { "Don't add anything to the pipeline".into() })
}

fn pipeline_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let company_ids = ids_of(&prev, "companyIds");
        let top = nf(&p, "top") as usize;
        if top == 0 || company_ids.is_empty() {
            return Ok(ActionResult::new(json!({ "companyIds": [], "dealIds": [] }), "Nothing added to the pipeline."));
        }
        let open = sc::strings(Some(&ctx.call("pipeline.openDeals", vec![json!(company_ids)]).await?));
        let rows = ctx.call("leads.companies", vec![json!(company_ids)]).await?;
        let by: HashMap<String, Value> = rows_of(&rows).iter().map(|c| (s_of(c, "id"), c.clone())).collect();
        let pick: Vec<String> = company_ids.iter().filter(|id| !open.contains(id) && by.contains_key(*id)).take(top).cloned().collect();
        let deals = if pick.is_empty() {
            vec![]
        } else {
            let rows: Vec<Value> = pick.iter().map(|id| json!({ "companyId": id, "title": by[id]["name"] })).collect();
            rows_of(&ctx.call("pipeline.createDeals", vec![json!(rows)]).await?).to_vec()
        };
        for d in &deals {
            let id = s_of(d, "id");
            ctx.record(NewItem::new("deal", &id, sc::s(d, "title")).link(format!("leads/pipeline/{id}"))).await?;
        }
        let already = company_ids.iter().take(top).filter(|id| open.contains(id)).count();
        let summary = format!("Added {} to the pipeline{}.", plural(deals.len() as f64, "company", "companies"), if already > 0 { format!(" ({already} were already on it)") } else { String::new() });
        Ok(ActionResult::new(json!({ "companyIds": deals.iter().map(|d| d["companyId"].clone()).collect::<Vec<_>>(), "dealIds": deals.iter().map(|d| d["id"].clone()).collect::<Vec<_>>() }), summary))
    })
}

// ---------------------------------------------------------------- leads.import

/// `String(x)` for JSON values.
pub fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 && f.abs() < 1e21 {
                format!("{}", f as i64)
            } else {
                n.to_string()
            }
        }
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `Math.max(0, Math.floor(Number(rows) || 0))`.
pub fn row_count(v: Option<&Value>) -> f64 {
    let n = match v {
        None => f64::NAN,
        Some(x) => crate::tasks::js::number(Some(x)),
    };
    if n.is_finite() && n != 0.0 {
        n.floor().max(0.0)
    } else {
        0.0
    }
}

/// The `fileValue` schema of leads.import (String(), not cleanText, on the file name and columns).
fn file_value(v: Option<&Value>) -> Value {
    let empty = json!({});
    let f = match v {
        Some(x) if !x.is_null() => x,
        _ => &empty,
    };
    let Some(batch) = f.get("batchId").filter(|b| sc::is_uuid(b)) else { return Value::Null };
    let filename = match f.get("filename") {
        None | Some(Value::Null) => "contacts.csv".to_string(),
        Some(x) => js_string(x),
    };
    let columns: Vec<String> = f.get("columns").and_then(Value::as_array).map(|a| a.iter().map(|c| sc::slice(&js_string(c), 80)).take(60).collect()).unwrap_or_default();
    json!({ "batchId": batch, "filename": sc::slice(&filename, 200), "rows": sc::num(row_count(f.get("rows"))), "columns": columns })
}

fn import_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("file", file_value(o.get("file")))]))
}

fn import_estimate(p: &Value) -> Estimate {
    let f = &p["file"];
    let rows = f.get("rows").and_then(Value::as_f64).unwrap_or(0.0);
    let text = if f.is_object() { format!("Import {} from {}", plural(rows, "row", "rows"), sc::s(f, "filename")) } else { "Import your contacts file".into() };
    Estimate::new(0.0, 0.0, 5.0 + (rows / 500.0).ceil(), text)
}

fn import_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let f = &p["file"];
        if !f.is_object() {
            return Err("Upload your contacts file first.".into());
        }
        ctx.progress("checking each row, skipping duplicates and do-not-contact addresses", Some(30.0));
        let r = ctx.call("leads.importBatch", vec![f["batchId"].clone()]).await?;
        for id in ids_of(&r, "companyIds") {
            ctx.record(NewItem::new("company", &id, "Imported company").link(format!("leads/companies/{id}"))).await?;
        }
        for c in sc::arr(&r, "contacts") {
            let id = s_of(c, "id");
            ctx.record(NewItem::new("contact", &id, sc::opt(c, "email").unwrap_or("Imported person")).link(format!("leads/contacts/{id}"))).await?;
        }
        let (added, skipped) = (nf(&r, "added"), nf(&r, "skipped"));
        let summary = format!("Imported {}{}.", plural(added, "person", "people"), if skipped > 0.0 { format!("; skipped {skipped} rows") } else { String::new() });
        Ok(ActionResult::new(json!({ "importId": r["importId"], "companyIds": r["companyIds"], "contacts": r["contacts"] }), summary))
    })
}

// ---------------------------------------------------------------- leads.merge

fn merge_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("from", sc::line(o.get("from"), 40, "import"))]))
}

fn merge_estimate(_: &Value) -> Estimate {
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE * 2.0, "Merge duplicates with the contacts you already have")
}

fn merge_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let contacts = sc::arr(&prev, "contacts").to_vec();
        let merges = ctx.call("leads.mergeDuplicates", vec![json!({ "companyIds": prev["companyIds"], "contactIds": contacts.iter().map(|c| c["id"].clone()).collect::<Vec<_>>() })]).await?;
        let merges = rows_of(&merges).to_vec();
        let mut into: HashMap<String, String> = HashMap::new();
        for m in &merges {
            let keep = s_of(m, "keep");
            for id in ids_of(m, "merged") {
                into.insert(id, keep.clone());
            }
            let link = if sc::s(m, "kind") == "company" { format!("leads/companies/{keep}") } else { format!("leads/contacts/{keep}") };
            ctx.record(NewItem::new("merge", &keep, sc::s(m, "label")).link(link).irreversible()).await?;
        }
        let follow = |id: &str| into.get(id).cloned().unwrap_or_else(|| id.to_string());
        let mut company_ids: Vec<String> = vec![];
        for id in ids_of(&prev, "companyIds") {
            let f = follow(&id);
            if !company_ids.contains(&f) {
                company_ids.push(f);
            }
        }
        // new Map(...): the last value for a key wins, at the key's first place.
        let mut keys: Vec<String> = vec![];
        let mut by: HashMap<String, Value> = HashMap::new();
        for c in &contacts {
            let id = follow(sc::s(c, "id"));
            let company = c.get("companyId").and_then(Value::as_str).filter(|x| !x.is_empty()).map(|x| json!(follow(x))).unwrap_or(Value::Null);
            let mut v = c.clone();
            v["id"] = json!(id);
            v["companyId"] = company;
            if !by.contains_key(&id) {
                keys.push(id.clone());
            }
            by.insert(id, v);
        }
        let out_contacts: Vec<Value> = keys.iter().map(|k| by[k].clone()).collect();
        let summary = if merges.is_empty() { "No duplicates to merge.".to_string() } else { format!("Merged {}.", plural(merges.len() as f64, "duplicate", "duplicates")) };
        Ok(ActionResult::new(json!({ "importId": prev["importId"], "companyIds": company_ids, "contacts": out_contacts }), summary))
    })
}

// ---------------------------------------------------------------- leads.tag

pub const RELATIONSHIPS: [&str; 3] = ["past_customer", "warm", "cold"];

pub fn relationship_list(r: &str) -> &'static str {
    match r {
        "past_customer" => "Past customers",
        "warm" => "Warm contacts",
        _ => "Cold prospects",
    }
}

/// relationshipOf(): a value in the file's relationship column, read as one of the three.
pub fn relationship_of(value: Option<&str>) -> Option<&'static str> {
    let v = sc::trim(&value.unwrap_or_default().to_lowercase()).to_string();
    if v.is_empty() {
        return None;
    }
    let re = |s: &str| fancy_regex::Regex::new(s).unwrap().is_match(&v).unwrap_or(false);
    if re(r"\b(past|former|ex|previous|old)\b.*\b(customer|client)s?\b|\bcustomer\b|\bclient\b|\bbought\b|\bpurchased\b") {
        return Some("past_customer");
    }
    if re(r"\bcold\b|\bunknown\b|\bnever\b|\bstranger\b") {
        return Some("cold");
    }
    if re(r"\bwarm\b|\bhot\b|\blead\b|\bprospect\b|\bintro\b|\breferr|\bmet\b|\bfriend\b|\bcontact\b|\binterested\b") {
        return Some("warm");
    }
    None
}

/// tagsByEmail: tags by email from the file, as single letters (leads.tag also checks `k.length <= 254`).
fn tags_by_email(v: Option<&Value>, check_len: bool) -> Value {
    let mut out = Map::new();
    if let Some(Value::Object(o)) = v {
        for (k, t) in o.iter().take(5000) {
            if k.contains('@') && (!check_len || sc::len16(k) <= 254) && matches!(t.as_str(), Some("p" | "w" | "c")) {
                out.insert(k.to_lowercase(), t.clone());
            }
        }
    }
    Value::Object(out)
}

/// The import recipe's tagsParam.
pub fn tags_param(v: Option<&Value>) -> Value {
    tags_by_email(v, false)
}

fn tag_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| {
        obj(vec![
            ("from", sc::line(o.get("from"), 40, "merge")),
            ("mode", sc::one_of(o.get("mode"), &["column", "past_customer", "warm", "cold"], "warm")),
            ("tags", tags_by_email(o.get("tags"), true)),
            ("otherwise", sc::one_of(o.get("otherwise"), &RELATIONSHIPS, "cold")),
        ])
    })
}

fn tag_estimate(p: &Value) -> Estimate {
    let mode = sc::s(p, "mode");
    let text = if mode == "column" { "Tag past customers, warm contacts and cold prospects from your file, one list each".to_string() } else { format!("Tag everyone as {}", relationship_list(mode).to_lowercase()) };
    Estimate::new(0.0, 0.0, L::SECONDS_WRITE, text)
}

fn tag_run(p: Value, ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let prev = ctx.output_of(sc::s(&p, "from"))?;
        let mode = s_of(&p, "mode");
        let mut by: HashMap<&str, Vec<String>> = RELATIONSHIPS.iter().map(|r| (*r, vec![])).collect();
        for c in sc::arr(&prev, "contacts") {
            let Some(company) = c.get("companyId").and_then(Value::as_str).filter(|x| !x.is_empty()) else { continue };
            let t: &str = if mode == "column" {
                let letter = c.get("email").and_then(Value::as_str).filter(|e| !e.is_empty()).and_then(|e| p["tags"].get(e.to_lowercase())).and_then(Value::as_str);
                match letter {
                    Some("p") => "past_customer",
                    Some("w") => "warm",
                    Some("c") => "cold",
                    _ => RELATIONSHIPS.iter().find(|r| **r == sc::s(&p, "otherwise")).copied().unwrap_or("cold"),
                }
            } else {
                RELATIONSHIPS.iter().find(|r| **r == mode).copied().unwrap_or("warm")
            };
            let l = by.get_mut(t).unwrap();
            if !l.iter().any(|x| x == company) {
                l.push(company.to_string());
            }
        }
        let mut parts: Vec<String> = vec![];
        for t in RELATIONSHIPS {
            let ids = by[t].clone();
            if ids.is_empty() {
                continue;
            }
            let name = relationship_list(t);
            let list = ctx.call("leads.list", vec![json!(name)]).await?;
            let list_id = s_of(&list, "id");
            if sc::b(&list, "created") {
                ctx.record(NewItem::new("list", &list_id, name).link(format!("leads/companies?list={list_id}"))).await?;
            }
            let added = ctx.call("leads.addToList", vec![json!(list_id), json!(ids)]).await?;
            if !sc::b(&list, "created") {
                for id in sc::strings(Some(&added)) {
                    ctx.record(NewItem::new("list_member", format!("{list_id}:{id}"), format!("Added to “{name}”"))).await?;
                }
            }
            parts.push(format!("{} {}", ids.len(), name.to_lowercase()));
        }
        let summary = if parts.is_empty() { "No one to tag.".to_string() } else { format!("Tagged {}.", parts.join(", ")) };
        Ok(ActionResult::new(json!({ "companyIds": by["warm"], "byTag": { "past_customer": by["past_customer"], "warm": by["warm"], "cold": by["cold"] } }), summary))
    })
}

// ---------------------------------------------------------------- leads.pick

fn pick_parse(v: &Value) -> Result<Value, String> {
    sc::parse_object(v, |o| obj(vec![("companyIds", sc::ids(o.get("companyIds"), L::KEEP as usize)), ("label", sc::line(o.get("label"), 120, ""))]))
}

fn pick_estimate(p: &Value) -> Estimate {
    let n = sc::arr(p, "companyIds").len() as f64;
    let label = sc::s(p, "label");
    Estimate::new(0.0, 0.0, 0.0, if label.is_empty() { format!("Pick {}", plural(n, "company", "companies")) } else { label.to_string() })
}

fn pick_run(p: Value, _ctx: ActionCtx) -> BoxFuture<StepResult> {
    Box::pin(async move {
        let n = sc::arr(&p, "companyIds").len() as f64;
        Ok(ActionResult::new(json!({ "companyIds": p["companyIds"] }), format!("Picked {}.", plural(n, "company", "companies"))))
    })
}

pub static ACTIONS: &[ActionDef] = &[
    ActionDef { key: "leads.find", parse: find_parse, estimate: find_estimate, run: find_run },
    ActionDef { key: "leads.save", parse: save_parse, estimate: save_estimate, run: save_run },
    ActionDef { key: "leads.enrich", parse: enrich_parse, estimate: enrich_estimate, run: enrich_run },
    ActionDef { key: "leads.pipeline", parse: pipeline_parse, estimate: pipeline_estimate, run: pipeline_run },
    ActionDef { key: "leads.import", parse: import_parse, estimate: import_estimate, run: import_run },
    ActionDef { key: "leads.merge", parse: merge_parse, estimate: merge_estimate, run: merge_run },
    ActionDef { key: "leads.tag", parse: tag_parse, estimate: tag_estimate, run: tag_run },
    ActionDef { key: "leads.pick", parse: pick_parse, estimate: pick_estimate, run: pick_run },
];
