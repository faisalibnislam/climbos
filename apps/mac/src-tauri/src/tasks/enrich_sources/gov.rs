//! Government contracts and grants a company won (packages/leads/src/gov-awards.ts): USAspending.gov (recipient by
//! name, then its contracts and grants of the last year) and the UK's Contracts Finder (awarded notices naming it).

use std::collections::BTreeSet;

use serde_json::{json, Map, Value};

use super::common::{cached, date_ms, iso, post_trusted, signal, DAY_MS};
use super::SourceCtx;
use crate::tasks::intel::js_regex;
use crate::tasks::intel::news::strip_accents;

pub const USASPENDING_API: &str = "https://api.usaspending.gov/api/v2";
pub const CONTRACTS_FINDER_API: &str = "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json";
pub const GOV_AWARD_DAYS: f64 = 365.0;
pub const GOV_FIRST_DAYS: f64 = 90.0;
pub const GOV_KEEP: usize = 150;

const LEGAL_FORMS: [&str; 27] = ["inc", "corp", "ltd", "llc", "llp", "lp", "plc", "co", "pllc", "pc", "gmbh", "ag", "sa", "sas", "sarl", "srl", "spa", "bv", "nv", "pty", "oy", "ab", "as", "aps", "kk", "lda", "cic"];

/// `govNameKeys(raw)` -> (strict, base).
pub fn gov_name_keys(raw: &str) -> (String, String) {
    let s = strip_accents(raw).to_lowercase().replace("&amp;", "&").replace('&', " and ");
    let mut s = crate::tasks::intel::trim(&js_regex(r"[^a-z0-9]+", false).replace_all(&s, " ")).to_string();
    for (re, to) in [(r"\bincorporated\b", "inc"), (r"\bcorporation\b", "corp"), (r"\blimited\b", "ltd"), (r"\bcompany\b", "co"), (r"\bl\s+l\s+c\b", "llc"), (r"\bl\s+l\s+p\b", "llp"), (r"\bp\s+l\s+c\b", "plc")] {
        s = js_regex(re, false).replace_all(&s, to).into_owned();
    }
    let words: Vec<&str> = s.split(' ').filter(|w| !w.is_empty()).collect();
    let strict = words.join(" ");
    let mut base = words.clone();
    if base.first() == Some(&"the") && base.len() > 1 {
        base.remove(0);
    }
    while base.len() > 1 && LEGAL_FORMS.contains(base.last().unwrap_or(&"")) {
        base.pop();
    }
    if base.len() > 2 && base.last() == Some(&"and") {
        base.pop();
    }
    (strict, base.join(" "))
}

pub fn name_base(raw: &str) -> String {
    gov_name_keys(raw).1
}

/// `sameCompanyName(names, candidate)`.
pub fn same_company_name(names: &[String], candidate: &str) -> bool {
    let c = name_base(candidate);
    if c.replace(' ', "").len() < 3 {
        return false;
    }
    names.iter().any(|n| name_base(n) == c)
}

fn match_quality(country_known: bool, ambiguous: bool) -> &'static str {
    if country_known && !ambiguous { "exact" } else { "probable" }
}

/// `govCountry(country)`.
pub fn gov_country(country: Option<&str>) -> Option<String> {
    let c = crate::tasks::intel::trim(country.unwrap_or("")).to_uppercase();
    if c.is_empty() {
        return None;
    }
    match c.as_str() {
        "UK" | "UNITED KINGDOM" => return Some("GB".into()),
        "USA" | "UNITED STATES" => return Some("US".into()),
        _ => {}
    }
    (c.len() == 2 && c.bytes().all(|b| b.is_ascii_uppercase())).then_some(c)
}

/// `govNames({ name, legalName })`.
pub fn gov_names(name: Option<&str>, legal_name: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for n in [legal_name, name] {
        let t = crate::tasks::intel::trim(n.unwrap_or("")).to_string();
        if t.encode_utf16().count() >= 2 && !out.iter().any(|o| gov_name_keys(o).0 == gov_name_keys(&t).0) {
            out.push(t);
        }
    }
    out
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) if !crate::tasks::intel::trim(s).is_empty() => {
            let x = crate::tasks::js::number(Some(v));
            x.is_finite().then_some(x)
        }
        _ => None,
    }
}

fn s(v: &Value) -> Option<String> {
    v.as_str().map(|x| crate::tasks::intel::trim(x).to_string()).filter(|x| !x.is_empty())
}

fn iso_day(ms: f64) -> String {
    crate::tasks::intel::cut(&iso(ms), 10)
}

async fn post_json(ctx: &SourceCtx, url: &str, body: &Value, who: &str) -> Result<Value, String> {
    let res = post_trusted(ctx, url, &body.to_string(), 30_000, 4_000_000).await?;
    if res.status == 429 {
        return Err(format!("{who} asked us to slow down (429)."));
    }
    if res.status >= 500 {
        return Err(format!("{who} is having trouble ({}).", res.status));
    }
    if res.status >= 400 {
        return Err(format!("{who} refused the request ({}).", res.status));
    }
    serde_json::from_str(&res.body).map_err(|_| format!("{who} sent an answer that isn't JSON."))
}

/// `parseUsRecipients(body)` -> `[{ name, uei, amount }]`.
pub fn parse_us_recipients(body: &Value) -> Vec<Value> {
    let Some(rows) = body["results"].as_array() else { return vec![] };
    let mut by: Vec<(String, Value)> = Vec::new();
    for r in rows {
        let (Some(name), Some(uei)) = (s(&r["name"]), s(&r["uei"])) else { continue };
        let amount = num(&r["amount"]).unwrap_or(0.0);
        match by.iter_mut().find(|(u, _)| *u == uei) {
            Some((_, prev)) => {
                if amount > prev["amount"].as_f64().unwrap_or(0.0) {
                    *prev = json!({ "name": name, "uei": uei, "amount": crate::tasks::intel::jn(amount) });
                }
            }
            None => by.push((uei.clone(), json!({ "name": name, "uei": uei, "amount": crate::tasks::intel::jn(amount) }))),
        }
    }
    by.into_iter().map(|(_, v)| v).collect()
}

/// `pickUsRecipient(recipients, c)` -> `{ name, uei, match }`.
pub fn pick_us_recipient(recipients: &[Value], names: &[String], country: Option<&str>) -> Option<Value> {
    let hits: Vec<&Value> = recipients.iter().filter(|r| same_company_name(names, r["name"].as_str().unwrap_or(""))).collect();
    let mut sorted = hits.clone();
    sorted.sort_by(|a, b| b["amount"].as_f64().unwrap_or(0.0).partial_cmp(&a["amount"].as_f64().unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
    let best = sorted.first()?;
    let ueis: BTreeSet<&str> = hits.iter().map(|h| h["uei"].as_str().unwrap_or("")).collect();
    Some(json!({ "name": best["name"], "uei": best["uei"], "match": match_quality(gov_country(country).as_deref() == Some("US"), ueis.len() > 1) }))
}

/// `parseUsAwards(body, uei, type, match)`.
pub fn parse_us_awards(body: &Value, uei: &str, kind: &str, quality: &str) -> Vec<Value> {
    let Some(rows) = body["results"].as_array() else { return vec![] };
    let mut out = Vec::new();
    for r in rows {
        if s(&r["Recipient UEI"]).as_deref() != Some(uei) {
            continue;
        }
        let Some(id) = s(&r["generated_internal_id"]) else { continue };
        out.push(json!({
            "source": "usaspending",
            "id": id,
            "type": kind,
            "recipient": s(&r["Recipient Name"]).unwrap_or_default(),
            "amount": num(&r["Award Amount"]).map(crate::tasks::intel::jn),
            "currency": "USD",
            "agency": s(&r["Awarding Agency"]),
            "subAgency": s(&r["Awarding Sub Agency"]),
            "date": s(&r["Base Obligation Date"]).or_else(|| s(&r["Start Date"])),
            "title": s(&r["Description"]).map(|d| crate::tasks::intel::cut(&d, 200)),
            "url": format!("https://www.usaspending.gov/award/{}", super::common::component(&id)),
            "match": quality,
        }));
    }
    out
}

/// `usAwardsQuery(uei, type, now)`.
pub fn us_awards_query(uei: &str, kind: &str, now: f64) -> Value {
    let date_field = if kind == "contract" { "Base Obligation Date" } else { "Start Date" };
    let codes = if kind == "contract" { json!(["A", "B", "C", "D"]) } else { json!(["02", "03", "04", "05"]) };
    let mut fields = vec!["Award ID", "Recipient Name", "Recipient UEI", "Award Amount", "Awarding Agency", "Awarding Sub Agency", "Start Date"];
    if kind == "contract" {
        fields.push("Base Obligation Date");
    }
    fields.extend(["Description", "generated_internal_id"]);
    json!({
        "filters": { "recipient_search_text": [uei], "award_type_codes": codes, "time_period": [{ "start_date": iso_day(now - GOV_AWARD_DAYS * DAY_MS), "end_date": iso_day(now), "date_type": "new_awards_only" }] },
        "fields": fields,
        "sort": date_field,
        "order": "desc",
        "limit": 25,
        "page": 1,
    })
}

/// JSON with keys in the TypeScript's order (the API reads it as JSON; the order is only for the request log).
fn body_in_order(pairs: &[(&str, Value)]) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert((*k).into(), v.clone());
    }
    Value::Object(m)
}

async fn read_us_awards(ctx: &SourceCtx, names: &[String], country: Option<&str>, known: Option<Value>) -> Result<(Value, Vec<Value>), String> {
    let now = (ctx.now)();
    let mut recipient = known;
    if recipient.is_none() {
        let mut found: Vec<Value> = Vec::new();
        for name in names {
            let c2 = ctx.clone();
            let n2 = name.clone();
            let (value, _) = cached(
                ctx,
                &format!("usaspending:recipients:v1:{}", gov_name_keys(name).0),
                7.0 * DAY_MS,
                || async move {
                    let body = body_in_order(&[("keyword", json!(crate::tasks::intel::cut(&n2, 100))), ("award_type", json!("all")), ("limit", json!(50)), ("page", json!(1)), ("order", json!("desc")), ("sort", json!("amount"))]);
                    Ok(Value::Array(parse_us_recipients(&post_json(&c2, &format!("{USASPENDING_API}/recipient/"), &body, "USAspending").await?)))
                },
                None,
            )
            .await?;
            for r in value.as_array().cloned().unwrap_or_default() {
                if !found.iter().any(|f| f["uei"] == r["uei"]) {
                    found.push(r);
                }
            }
        }
        recipient = pick_us_recipient(&found, names, country);
    }
    let Some(recipient) = recipient else { return Ok((Value::Null, vec![])) };
    let uei = recipient["uei"].as_str().unwrap_or("").to_string();
    let quality = recipient["match"].as_str().unwrap_or("probable").to_string();
    let mut awards = Vec::new();
    for kind in ["contract", "grant"] {
        let (c2, u2) = (ctx.clone(), uei.clone());
        let (value, _) = cached(
            ctx,
            &format!("usaspending:awards:v1:{uei}:{kind}:{}", iso_day(now)),
            DAY_MS,
            || async move { post_json(&c2, &format!("{USASPENDING_API}/search/spending_by_award/"), &us_awards_query(&u2, kind, now), "USAspending").await },
            None,
        )
        .await?;
        awards.extend(parse_us_awards(&value, &uei, kind, &quality));
    }
    Ok((recipient, awards))
}

/// `parseContractsFinder(body, c)`.
pub fn parse_contracts_finder(body: &Value, names: &[String], country: Option<&str>) -> Vec<Value> {
    let Some(list) = body["noticeList"].as_array() else { return vec![] };
    let known = gov_country(country).as_deref() == Some("GB");
    let split = js_regex(r"\s*(?:;|\n|\r)\s*", false);
    let mut out = Vec::new();
    for n in list {
        let i = &n["item"];
        let Some(id) = s(&i["id"]) else { continue };
        let Some(supplier) = s(&i["awardedSupplier"]).map(|x| x.replace("&amp;", "&")) else { continue };
        let Some(named) = split.split(&supplier).find(|x| same_company_name(names, x)).map(str::to_string) else { continue };
        let value = num(&i["awardedValue"]);
        out.push(json!({
            "source": "contracts_finder",
            "id": id,
            "type": "contract",
            "recipient": named,
            "amount": value.filter(|v| *v > 0.0).map(crate::tasks::intel::jn),
            "currency": "GBP",
            "agency": s(&i["organisationName"]).map(|x| x.replace("&amp;", "&")),
            "subAgency": null,
            "date": s(&i["awardedDate"]).map(|d| crate::tasks::intel::cut(&d, 10)).or_else(|| s(&i["publishedDate"]).map(|d| crate::tasks::intel::cut(&d, 10))),
            "title": s(&i["title"]).map(|t| crate::tasks::intel::cut(&t.replace("&amp;", "&"), 200)),
            "url": format!("https://www.contractsfinder.service.gov.uk/Notice/{}", super::common::component(&id)),
            "match": match_quality(known, false),
        }));
    }
    out
}

async fn read_uk_awards(ctx: &SourceCtx, names: &[String], country: Option<&str>) -> Result<Vec<Value>, String> {
    let now = (ctx.now)();
    let mut out: Vec<Value> = Vec::new();
    for name in names {
        let (strict, base) = gov_name_keys(name);
        let c2 = ctx.clone();
        let (value, _) = cached(
            ctx,
            &format!("contracts_finder:v1:{strict}:{}", iso_day(now)),
            DAY_MS,
            || async move {
                let criteria = body_in_order(&[
                    ("types", json!(["Contract"])),
                    ("statuses", json!(["Awarded"])),
                    ("keyword", json!(crate::tasks::intel::cut(&base, 100))),
                    ("publishedFrom", json!(format!("{}T00:00:00", iso_day(now - GOV_AWARD_DAYS * DAY_MS)))),
                    ("publishedTo", json!(format!("{}T23:59:59", iso_day(now)))),
                ]);
                post_json(&c2, CONTRACTS_FINDER_API, &body_in_order(&[("searchCriteria", criteria), ("size", json!(100))]), "Contracts Finder").await
            },
            None,
        )
        .await?;
        for a in parse_contracts_finder(&value, names, country) {
            if !out.iter().any(|o| o["id"] == a["id"]) {
                out.push(a);
            }
        }
    }
    Ok(out)
}

/// `Math.round(amount).toLocaleString("en-US")`.
fn grouped(n: f64) -> String {
    let r = crate::tasks::intel::round(n) as i64;
    let digits = r.abs().to_string();
    let mut out = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    if r < 0 { format!("-{out}") } else { out }
}

fn one_decimal(x: f64) -> String {
    let t = crate::tasks::intel::to_fixed(x, 1);
    t.strip_suffix(".0").map(str::to_string).unwrap_or(t)
}

/// `formatAmount(amount, currency)`.
pub fn format_amount(amount: Option<f64>, currency: &str) -> Option<String> {
    let a = amount.filter(|a| *a > 0.0)?;
    let sym = if currency == "USD" { "$" } else { "£" };
    Some(if a >= 1e9 {
        format!("{sym}{}B", one_decimal(a / 1e9))
    } else if a >= 1e6 {
        format!("{sym}{}M", one_decimal(a / 1e6))
    } else {
        format!("{sym}{}", grouped(a))
    })
}

fn award_strength(a: &Value) -> f64 {
    let usd = a["amount"].as_f64().unwrap_or(0.0) * if a["currency"] == "GBP" { 1.25 } else { 1.0 };
    let base = if usd >= 1e6 { 0.8 } else if usd >= 1e5 { 0.7 } else { 0.6 };
    if a["match"] == "exact" { base } else { crate::tasks::intel::round(base * 0.6 * 100.0) / 100.0 }
}

/// `govSignals(awards, prev, { now })`.
pub fn gov_signals(awards: &[Value], prev: Option<&Value>, now: f64) -> Vec<Value> {
    let known: BTreeSet<String> = prev.map(|p| super::common::strings(&p["awards"])).unwrap_or_default().into_iter().collect();
    let mut out = Vec::new();
    for a in awards {
        let src = a["source"].as_str().unwrap_or("");
        let id = a["id"].as_str().unwrap_or("");
        if known.contains(&format!("{src}:{id}")) {
            continue;
        }
        let at = a["date"].as_str().and_then(|d| date_ms(&format!("{}T00:00:00Z", crate::tasks::intel::cut(d, 10))));
        if prev.is_none() && at.is_none_or(|t| now - t > GOV_FIRST_DAYS * DAY_MS) {
            continue;
        }
        let amount = format_amount(a["amount"].as_f64(), a["currency"].as_str().unwrap_or(""));
        let agency = match a["agency"].as_str() {
            Some(ag) => {
                let sub = a["subAgency"].as_str().filter(|s| *s != ag).map(|s| format!(" ({s})")).unwrap_or_default();
                format!("{ag}{sub}")
            }
            None => "a public body".into(),
        };
        let what = if a["type"] == "grant" { "grant" } else { "contract" };
        let probable = if a["match"] == "probable" { "Probable match: " } else { "" };
        let source_name = if src == "usaspending" { "USAspending.gov" } else { "Contracts Finder" };
        let won = match &amount {
            Some(x) => format!("a {x} {what}"),
            None => format!("a {what}"),
        };
        out.push(signal(
            "budget",
            &crate::tasks::intel::cut(&format!("{probable}Won {won} from {agency} ({source_name})"), 300),
            &format!("Won {}government {what}", amount.as_ref().map(|x| format!("a {x} ")).unwrap_or_else(|| "a ".into())),
            json!({ "award_id": id, "type": a["type"], "amount": a["amount"], "currency": a["currency"], "agency": a["agency"], "sub_agency": a["subAgency"], "recipient": a["recipient"], "date": a["date"], "title": a["title"], "match": a["match"] }),
            award_strength(a),
            at.map(|t| json!(iso(t))).unwrap_or(Value::Null),
            src,
            a["url"].clone(),
            &format!("{src}:{id}"),
        ));
    }
    out.sort_by(|a, b| crate::tasks::js::locale_compare(&super::common::js_string(&b["eventAt"]), &super::common::js_string(&a["eventAt"])));
    out.truncate(3);
    out
}

/// `govState(awards, prev, us, at)`; `us` None for "undefined" (left out).
pub fn gov_state(awards: &[Value], prev: Option<&Value>, us: Option<Value>, at: &str) -> Value {
    let mut ids: Vec<String> = Vec::new();
    for x in prev.map(|p| super::common::strings(&p["awards"])).unwrap_or_default().into_iter().chain(awards.iter().map(|a| format!("{}:{}", a["source"].as_str().unwrap_or(""), a["id"].as_str().unwrap_or("")))) {
        if !ids.contains(&x) {
            ids.push(x);
        }
    }
    if ids.len() > GOV_KEEP {
        ids = ids.split_off(ids.len() - GOV_KEEP);
    }
    let sum = |cur: &str| crate::tasks::intel::round(awards.iter().filter(|a| a["currency"] == cur).map(|a| a["amount"].as_f64().unwrap_or(0.0)).sum::<f64>());
    let mut m = Map::new();
    if let Some(u) = us {
        m.insert("us".into(), u);
    }
    m.insert("awards".into(), json!(ids));
    m.insert("count_12m".into(), json!(awards.len()));
    m.insert("total_usd_12m".into(), crate::tasks::intel::jn(sum("USD")));
    m.insert("total_gbp_12m".into(), crate::tasks::intel::jn(sum("GBP")));
    m.insert("at".into(), json!(at));
    Value::Object(m)
}

/// `describeGov(awards, checked, us)`.
pub fn describe_gov(awards: &[Value], checked: &[&str], us: &Value) -> String {
    if checked.is_empty() {
        return "Not a US or UK company: no government awards to look up.".into();
    }
    if awards.is_empty() {
        return format!("No government contracts or grants in the last year ({}).", checked.join(" and "));
    }
    let total = |cur: &str| awards.iter().filter(|a| a["currency"] == cur).map(|a| a["amount"].as_f64().unwrap_or(0.0)).sum::<f64>();
    let totals: Vec<String> = [format_amount(Some(total("USD")), "USD"), format_amount(Some(total("GBP")), "GBP")].into_iter().flatten().collect();
    let probable = if awards.iter().any(|a| a["match"] == "probable") { " (probable match)" } else { "" };
    let us_part = if us.is_object() { format!("; USAspending recipient {} (UEI {})", us["name"].as_str().unwrap_or(""), us["uei"].as_str().unwrap_or("")) } else { String::new() };
    format!(
        "{} government award{} in the last year{}{probable}{us_part}.",
        awards.len(),
        if awards.len() == 1 { "" } else { "s" },
        if totals.is_empty() { String::new() } else { format!(", {} in all", totals.join(" and ")) }
    )
}

/// `readGovAwards(c, prev)` -> (awards, us: None for undefined, checked).
pub async fn read_gov_awards(ctx: &SourceCtx, name: Option<&str>, legal_name: Option<&str>, country: Option<&str>, prev: Option<&Value>) -> Result<(Vec<Value>, Option<Value>, Vec<&'static str>), String> {
    let c = gov_country(country);
    let names = gov_names(name, legal_name);
    if names.is_empty() {
        return Ok((vec![], None, vec![]));
    }
    let mut awards = Vec::new();
    let mut checked = Vec::new();
    let mut us = None;
    if c.is_none() || c.as_deref() == Some("US") {
        let known = prev.map(|p| p["us"].clone()).filter(|u| u.is_object() && u["match"] == "exact");
        let (recipient, a) = read_us_awards(ctx, &names, country, known).await?;
        us = Some(recipient);
        awards.extend(a);
        checked.push("USAspending.gov");
    }
    if c.is_none() || c.as_deref() == Some("GB") {
        awards.extend(read_uk_awards(ctx, &names, country).await?);
        checked.push("Contracts Finder");
    }
    Ok((awards, us, checked))
}
