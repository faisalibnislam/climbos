//! Reported financials (@climbos/leads intel-sources/financials.ts): SEC EDGAR company concepts (XBRL) for US
//! filers, the latest Companies House accounts (inline XBRL, downloaded only when new) for UK companies, growth and
//! decline signals from the stored periods, and the worker's company_financials rows (intel-sources.ts
//! saveFinancials, storedFinancials).

use std::collections::HashMap;

use serde_json::{json, Value};

use super::filings::{ch_auth, companies_house_url, encode_component, COMPANIES_HOUSE_API};
use super::signals::SignalDraft;
use super::watch_http::{SourceClient, SourceError, SourceInfo, SourceReq};
use super::{cut, date_parse, jn, round, round3, to_fixed};
use crate::db::DbError;
use crate::js_re;
use crate::tasks::db::{num, Tx};
use crate::tasks::js::locale_compare;

pub const SEC_INFO: SourceInfo = SourceInfo { name: "SEC EDGAR XBRL", requests: 1.0, per_ms: 150.0, attempts: 3, base_ms: 2_000.0, max_wait_ms: 30_000.0 };
pub const CH_INFO: SourceInfo = SourceInfo { name: "Companies House", requests: 1.0, per_ms: 600.0, attempts: 2, base_ms: 5_000.0, max_wait_ms: 60_000.0 };
pub const SEC_CONCEPT_API: &str = "https://data.sec.gov/api/xbrl/companyconcept";
pub const CH_DOCUMENT_API: &str = "https://document-api.company-information.service.gov.uk";
const DAY: f64 = 86_400_000.0;

/// One figure as the company reported it.
#[derive(Debug, Clone, PartialEq)]
pub struct ReportedFigure {
    pub source: String,
    pub metric: String,
    pub period_start: Option<String>,
    pub period_end: String,
    pub value: f64,
    pub currency: String,
    pub fiscal_year: Option<f64>,
    pub form: Option<String>,
    pub filed: Option<String>,
    pub concept: String,
    pub filing_id: Option<String>,
    pub source_url: String,
}

impl ReportedFigure {
    pub fn to_json(&self) -> Value {
        json!({
            "source": self.source, "metric": self.metric, "periodStart": self.period_start, "periodEnd": self.period_end, "value": jn(self.value),
            "currency": self.currency, "fiscalYear": self.fiscal_year.map(jn), "form": self.form, "filed": self.filed, "concept": self.concept,
            "filingId": self.filing_id, "sourceUrl": self.source_url,
        })
    }
    pub fn from_json(v: &Value) -> Self {
        let s = |k: &str| v[k].as_str().map(str::to_string);
        ReportedFigure {
            source: s("source").unwrap_or_default(),
            metric: s("metric").unwrap_or_default(),
            period_start: s("periodStart"),
            period_end: s("periodEnd").unwrap_or_default(),
            value: v["value"].as_f64().unwrap_or(f64::NAN),
            currency: s("currency").unwrap_or_default(),
            fiscal_year: v["fiscalYear"].as_f64(),
            form: s("form"),
            filed: s("filed"),
            concept: s("concept").unwrap_or_default(),
            filing_id: s("filingId"),
            source_url: s("sourceUrl").unwrap_or_default(),
        }
    }
}

fn is_day(v: &Value) -> Option<String> {
    v.as_str().filter(|s| js_re!(r"^\d{4}-\d{2}-\d{2}$").is_match(s)).map(str::to_string)
}

fn day_ms(d: &str) -> f64 {
    date_parse(&format!("{d}T00:00:00Z")).unwrap_or(f64::NAN)
}

fn days(a: &str, b: &str) -> f64 {
    (day_ms(b) - day_ms(a)) / DAY
}

fn digits(cik: &str) -> String {
    cik.chars().filter(char::is_ascii_digit).collect()
}

pub fn sec_concept_url(cik: &str, concept: &str) -> String {
    format!("{SEC_CONCEPT_API}/CIK{:0>10}/us-gaap/{concept}.json", digits(cik))
}

fn number_text(s: &str) -> String {
    jn(crate::tasks::js::number(Some(&json!(s)))).to_string()
}

fn sec_company_url(cik: &str) -> String {
    format!("https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK={cik:0>10}")
}

fn sec_concepts(metric: &str) -> &'static [&'static str] {
    match metric {
        "revenue" => &["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"],
        "net_income" => &["NetIncomeLoss"],
        _ => &["Assets"],
    }
}

const ANNUAL_FORMS: [&str; 7] = ["10-K", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A", "10-KT"];

/// Annual figures in one company-concept answer, one per period end (the latest filing wins).
pub fn parse_sec_concept(body: &Value, metric: &str, cik: &str) -> Vec<ReportedFigure> {
    let Some(tag) = body["tag"].as_str() else { return vec![] };
    let mut by_end: Vec<ReportedFigure> = Vec::new();
    let Some(units) = body["units"].as_object() else { return vec![] };
    for (unit, facts) in units {
        let Some(facts) = facts.as_array().filter(|_| js_re!(r"^[A-Z]{3}$").is_match(unit)) else { continue };
        for f in facts {
            let (Some(end), Some(val)) = (is_day(&f["end"]), f["val"].as_f64().filter(|v| v.is_finite())) else { continue };
            let form = f["form"].as_str().unwrap_or("");
            if f["fp"].as_str() != Some("FY") || !ANNUAL_FORMS.contains(&form) {
                continue;
            }
            let start = is_day(&f["start"]);
            if metric != "total_assets" {
                let Some(st) = &start else { continue };
                let len = days(st, &end);
                if len < 350.0 || len > 380.0 {
                    continue;
                }
            } else if start.is_some() {
                continue;
            }
            let filed = is_day(&f["filed"]);
            let accn = f["accn"].as_str().map(str::to_string);
            let prev = by_end.iter().position(|p| p.period_end == end);
            if let Some(i) = prev {
                if by_end[i].filed.clone().unwrap_or_default() >= filed.clone().unwrap_or_default() {
                    continue;
                }
            }
            let fig = ReportedFigure {
                source: "sec_edgar".into(),
                metric: metric.into(),
                period_start: start,
                fiscal_year: Some(crate::tasks::js::number(Some(&json!(cut(&end, 4))))),
                period_end: end,
                value: val,
                currency: unit.clone(),
                form: Some(form.into()),
                filed,
                concept: format!("us-gaap:{tag}"),
                source_url: match &accn {
                    Some(a) => format!("https://www.sec.gov/Archives/edgar/data/{}/{}/", number_text(&digits(cik)), a.replace('-', "")),
                    None => sec_company_url(cik),
                },
                filing_id: accn,
            };
            match prev {
                Some(i) => by_end[i] = fig,
                None => by_end.push(fig),
            }
        }
    }
    by_end.sort_by(|a, b| locale_compare(&a.period_end, &b.period_end));
    by_end
}

/// A US filer's annual revenue, net income and total assets for the last six years.
pub async fn read_sec_financials(client: &SourceClient, cik: &str, ua: &str, now: f64) -> Result<Vec<ReportedFigure>, SourceError> {
    let mut out = Vec::new();
    for metric in ["revenue", "net_income", "total_assets"] {
        let mut have: Vec<String> = Vec::new();
        for concept in sec_concepts(metric) {
            let req = SourceReq { url: sec_concept_url(cik, concept), user_agent: Some(ua.into()), ok_statuses: vec![404], accept: Some("application/json".into()), max_bytes: Some(20_000_000), ..Default::default() };
            let (status, body, _) = client.json(&req).await?;
            let Some(body) = body.filter(|b| status != 404 && !b.is_null() && *b != json!(false)) else { continue };
            for f in parse_sec_concept(&body, metric, cik) {
                if have.contains(&f.period_end) {
                    continue;
                }
                have.push(f.period_end.clone());
                out.push(f);
            }
        }
    }
    let year = chrono::DateTime::from_timestamp_millis(now as i64).map(|d| chrono::Datelike::year(&d)).unwrap_or(1970);
    let cutoff = format!("{}-01-01", year - 6);
    Ok(out.into_iter().filter(|f| f.period_end >= cutoff).collect())
}

// ---------------------------------------------------------------- Companies House accounts (inline XBRL)

fn ch_metric(local: &str) -> Option<&'static str> {
    Some(match local {
        "TurnoverRevenue" | "Turnover" | "Revenue" => "revenue",
        "ProfitLoss" | "ProfitLossForPeriod" => "net_income",
        "NetAssetsLiabilities" | "NetAssetsLiabilitiesIncludingPensionAssetLiability" => "net_assets",
        "TotalAssetsLessCurrentLiabilities" => "total_assets_less_current_liabilities",
        "CurrentAssets" => "current_assets",
        "CashBankOnHand" | "CashBankInHand" => "cash",
        _ => return None,
    })
}

fn attr(tag: &str, name: &str) -> Option<String> {
    super::js_regex(&format!(r#"\b{name}\s*=\s*["']([^"']*)["']"#), true).captures(tag).map(|m| m[1].to_string())
}

/// The number an ix:nonFraction shows, with its format, scale and sign.
pub fn ix_number(text: &str, format: Option<&str>, scale: Option<&str>, sign: Option<&str>) -> Option<f64> {
    let fmt = format.unwrap_or("").to_lowercase();
    let raw = js_re!(r"<[^>]*>").replace_all(text, "");
    let raw = js_re!(r"&nbsp;|&#160;").replace_all(&raw, " ");
    let raw = super::trim(&raw);
    let mut n = if js_re!(r"zerodash|fixed-?zero|nocontent").is_match(&fmt) || js_re!(r"^[-–—]$").is_match(raw) {
        0.0
    } else {
        let s = js_re!(r"[\s\x{A0}]").replace_all(raw, "").into_owned();
        let s = if js_re!(r"numcommadecimal|num-comma-decimal").is_match(&fmt) { s.replace('.', "").replacen(',', ".", 1) } else { s.replace(',', "") };
        if !js_re!(r"^\d+(\.\d+)?$").is_match(&s) {
            return None;
        }
        s.parse::<f64>().ok()?
    };
    let scale = scale.filter(|s| js_re!(r"^-?\d+$").is_match(s)).and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
    n *= 10f64.powf(scale);
    Some(if sign == Some("-") { -n } else { n })
}

struct Ctx {
    start: Option<String>,
    end: Option<String>,
    instant: Option<String>,
    dimensional: bool,
}

/// The figures in an inline XBRL accounts document (dimensional contexts, non-currency units and disagreeing tags
/// left out), sorted by metric and period end.
pub fn parse_ixbrl_accounts(html: &str, filing_id: Option<&str>, filed: Option<&str>, form: Option<&str>, url: &str) -> Vec<ReportedFigure> {
    let mut contexts: HashMap<String, Ctx> = HashMap::new();
    for m in js_re!(r#"<(?:\w+:)?context\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)</(?:\w+:)?context>"#, i).captures_iter(html) {
        let body = &m[2];
        let get = |t: &str| super::js_regex(&format!(r"<(?:\w+:)?{t}>\s*([0-9-]{{10}})\s*<"), true).captures(body).map(|c| c[1].to_string());
        contexts.insert(m[1].to_string(), Ctx { start: get("startDate"), end: get("endDate"), instant: get("instant"), dimensional: js_re!(r"<(?:\w+:)?(?:segment|scenario)\b", i).is_match(body) });
    }
    let mut units: HashMap<String, String> = HashMap::new();
    for m in js_re!(r#"<(?:\w+:)?unit\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)</(?:\w+:)?unit>"#, i).captures_iter(html) {
        let measure = js_re!(r"<(?:\w+:)?measure>\s*([^<\s]+)\s*<", i).captures(&m[2]).map(|c| c[1].to_string()).unwrap_or_default();
        if let Some(c) = js_re!(r"^iso4217:([A-Z]{3})$", i).captures(&measure) {
            units.insert(m[1].to_string(), c[1].to_uppercase());
        }
    }
    let mut seen: Vec<(String, ReportedFigure, bool)> = Vec::new();
    for m in js_re!(r"<ix:nonFraction\b([^>]*?)(?:/>|>([\s\S]*?)</ix:nonFraction>)", i).captures_iter(html) {
        let tag = &m[1];
        let name = attr(tag, "name").unwrap_or_default();
        let local = name.rsplit(':').next().unwrap_or("");
        let Some(metric) = ch_metric(local) else { continue };
        if js_re!(r#"\bxsi:nil\s*=\s*["']true"#, i).is_match(tag) {
            continue;
        }
        let (Some(ctx), Some(currency)) = (contexts.get(&attr(tag, "contextRef").unwrap_or_default()), units.get(&attr(tag, "unitRef").unwrap_or_default())) else { continue };
        if ctx.dimensional {
            continue;
        }
        let Some(value) = ix_number(m.get(2).map(|g| g.as_str()).unwrap_or(""), attr(tag, "format").as_deref(), attr(tag, "scale").as_deref(), attr(tag, "sign").as_deref()) else { continue };
        let duration = metric == "revenue" || metric == "net_income";
        let period_end = if duration { ctx.end.clone() } else { ctx.instant.clone().or_else(|| ctx.end.clone()) };
        let period_start = if duration { ctx.start.clone() } else { None };
        let Some(period_end) = period_end else { continue };
        if duration && period_start.is_none() {
            continue;
        }
        let key = format!("{metric}:{}:{period_end}", period_start.clone().unwrap_or_default());
        let fig = ReportedFigure {
            source: "companies_house".into(),
            metric: metric.into(),
            period_start,
            fiscal_year: Some(crate::tasks::js::number(Some(&json!(cut(&period_end, 4))))),
            period_end,
            value,
            currency: currency.clone(),
            form: form.map(str::to_string),
            filed: filed.map(str::to_string),
            concept: name.clone(),
            filing_id: filing_id.map(str::to_string),
            source_url: url.into(),
        };
        match seen.iter_mut().find(|(k, _, _)| *k == key) {
            None => seen.push((key, fig, false)),
            Some(prev) => {
                if prev.1.value != value || prev.1.currency != *currency {
                    prev.2 = true;
                }
            }
        }
    }
    let mut out: Vec<ReportedFigure> = seen.into_iter().filter(|x| !x.2).map(|x| x.1).collect();
    out.sort_by(|a, b| locale_compare(&a.metric, &b.metric).then_with(|| locale_compare(&a.period_end, &b.period_end)));
    out
}

/// An accounts filing (filing history, category accounts).
#[derive(Debug, Clone, PartialEq)]
pub struct AccountsFiling {
    pub transaction_id: String,
    pub date: Option<String>,
    pub kind: Option<String>,
    pub description: Option<String>,
    pub made_up_to: Option<String>,
    pub metadata_url: Option<String>,
}

impl AccountsFiling {
    pub fn to_json(&self) -> Value {
        json!({ "transactionId": self.transaction_id, "date": self.date, "type": self.kind, "description": self.description, "madeUpTo": self.made_up_to, "metadataUrl": self.metadata_url })
    }
}

/// Accounts filings, newest first.
pub fn parse_accounts_filings(body: &Value) -> Vec<AccountsFiling> {
    let Some(items) = body["items"].as_array() else { return vec![] };
    let mut out: Vec<AccountsFiling> = items
        .iter()
        .filter(|i| i["category"].as_str() == Some("accounts") && i["transaction_id"].is_string())
        .map(|i| {
            let meta = i["links"]["document_metadata"].as_str().filter(|m| m.starts_with(&format!("{CH_DOCUMENT_API}/document/"))).map(str::to_string);
            AccountsFiling {
                transaction_id: i["transaction_id"].as_str().unwrap().to_string(),
                date: is_day(&i["date"]),
                kind: i["type"].as_str().map(str::to_string),
                description: i["description"].as_str().map(str::to_string),
                made_up_to: is_day(&i["description_values"]["made_up_date"]),
                metadata_url: meta,
            }
        })
        .collect();
    let text = |d: &Option<String>| d.clone().unwrap_or_else(|| "null".into());
    out.sort_by(|a, b| locale_compare(&text(&b.date), &text(&a.date)));
    out
}

/// "accounts-with-accounts-type-micro-entity" → "micro entity".
fn accounts_type(description: Option<&str>) -> Option<String> {
    let d = description?;
    Some(cut(&d.strip_prefix("accounts-with-accounts-type-").unwrap_or(d).replace('-', " "), 60))
}

/// The latest accounts filing and, when it is new and inline XBRL, its figures.
pub struct ChReading {
    pub figures: Vec<ReportedFigure>,
    pub latest: Option<AccountsFiling>,
    pub format: &'static str,
    pub unchanged: bool,
}

pub async fn read_ch_financials(client: &SourceClient, number: &str, key: &str, known: Option<&str>) -> Result<ChReading, SourceError> {
    let auth = vec![ch_auth(key)];
    let number = number.to_uppercase();
    let none = |latest, format, unchanged| ChReading { figures: vec![], latest, format, unchanged };
    let req = SourceReq { url: format!("{COMPANIES_HOUSE_API}/company/{}/filing-history?category=accounts&items_per_page=5", encode_component(&number)), headers: auth.clone(), ok_statuses: vec![404], ..Default::default() };
    let (status, body, _) = client.json(&req).await?;
    if status == 404 {
        return Ok(none(None, "none", false));
    }
    let Some(latest) = parse_accounts_filings(&body.unwrap_or(Value::Null)).into_iter().next() else { return Ok(none(None, "none", false)) };
    if known.is_some_and(|k| !k.is_empty() && k == latest.transaction_id) {
        return Ok(none(Some(latest), "none", true));
    }
    let Some(meta_url) = latest.metadata_url.clone() else { return Ok(none(Some(latest), "pdf_only", false)) };
    let (_, meta, _) = client.json(&SourceReq { url: meta_url.clone(), headers: auth.clone(), ok_statuses: vec![404], ..Default::default() }).await?;
    if !meta.as_ref().and_then(|m| m["resources"].as_object()).is_some_and(|r| r.contains_key("application/xhtml+xml")) {
        return Ok(none(Some(latest), "pdf_only", false));
    }
    let doc = client
        .request(&SourceReq { url: format!("{meta_url}/content"), headers: auth, accept: Some("application/xhtml+xml".into()), max_bytes: Some(15_000_000), ok_statuses: vec![404, 406], ..Default::default() })
        .await?;
    if doc.status >= 400 {
        return Ok(none(Some(latest), "pdf_only", false));
    }
    let url = format!("{}/filing-history/{}/document?format=xhtml&download=0", companies_house_url(&number), encode_component(&latest.transaction_id));
    let figures = parse_ixbrl_accounts(&doc.body, Some(&latest.transaction_id), latest.date.as_deref(), accounts_type(latest.description.as_deref()).as_deref(), &url);
    Ok(ChReading { figures, latest: Some(latest), format: "ixbrl", unchanged: false })
}

// ---------------------------------------------------------------- growth and decline

fn fin_money(n: f64, cur: &str) -> String {
    let sym = match cur {
        "USD" => "$".to_string(),
        "GBP" => "£".to_string(),
        "EUR" => "€".to_string(),
        c => format!("{c} "),
    };
    let a = n.abs();
    let short = |x: f64| to_fixed(x, 1).strip_suffix(".0").map(str::to_string).unwrap_or_else(|| to_fixed(x, 1));
    let s = if a >= 1e9 {
        format!("{}B", short(a / 1e9))
    } else if a >= 1e6 {
        format!("{}M", short(a / 1e6))
    } else if a >= 1e3 {
        format!("{}K", jn(round(a / 1e3)))
    } else {
        jn(round(a)).to_string()
    };
    format!("{}{sym}{s}", if n < 0.0 { "-" } else { "" })
}

pub const FINANCIALS_NEWS_DAYS: f64 = 400.0;

/// Growth and decline from the latest two annual periods of each metric.
pub fn financial_signals(figures: &[ReportedFigure], now: f64) -> Vec<SignalDraft> {
    let mut groups: Vec<(String, Vec<&ReportedFigure>)> = Vec::new();
    for f in figures {
        let k = format!("{}:{}", f.source, f.metric);
        match groups.iter_mut().find(|(g, _)| *g == k) {
            Some(g) => g.1.push(f),
            None => groups.push((k, vec![f])),
        }
    }
    let mut out = Vec::new();
    for (_, mut list) in groups {
        list.sort_by(|a, b| locale_compare(&a.period_end, &b.period_end));
        let n = list.len();
        if n < 2 {
            continue;
        }
        let (cur, prev) = (list[n - 1], list[n - 2]);
        if cur.currency != prev.currency {
            continue;
        }
        let gap = days(&prev.period_end, &cur.period_end);
        if gap < 300.0 || gap > 430.0 {
            continue;
        }
        let filed_at = cur.filed.as_deref().map(day_ms).unwrap_or(f64::NAN);
        if filed_at.is_finite() && now - filed_at > FINANCIALS_NEWS_DAYS * DAY {
            continue;
        }
        let place = if cur.source == "sec_edgar" {
            format!("SEC {}", cur.form.as_deref().unwrap_or("filing"))
        } else {
            format!("Companies House{}", cur.form.as_deref().filter(|f| !f.is_empty()).map(|f| format!(", {f} accounts")).unwrap_or_default())
        };
        let year = format!("FY ending {}", cur.period_end);
        let detail = json!({
            "metric": cur.metric, "period_end": cur.period_end, "previous_period_end": prev.period_end, "value": jn(cur.value), "previous_value": jn(prev.value),
            "currency": cur.currency, "concept": cur.concept, "filing": cur.filing_id, "form": cur.form, "basis": "reported",
        });
        let make = |title: String, reason: &str, strength: f64, key: String, extra: Value| {
            let mut d = detail.clone();
            for (k, v) in extra.as_object().unwrap() {
                d[k] = v.clone();
            }
            let mut s = SignalDraft::new("financials", title, d);
            s.reason = Some(reason.into());
            s.strength = Some(strength);
            s.event_at = Some(format!("{}T00:00:00Z", cur.filed.as_deref().unwrap_or(&cur.period_end)));
            s.source = Some(cur.source.clone());
            s.source_url = Some(cur.source_url.clone());
            s.dedupe_key = Some(key);
            s
        };
        let m = |v: f64| fin_money(v, &cur.currency);
        if cur.metric == "revenue" && prev.value > 0.0 {
            let change = (cur.value - prev.value) / prev.value;
            let pct = round(change * 100.0);
            if change >= 0.15 {
                out.push(make(
                    format!("Revenue up {}% to {} ({year}, {place})", jn(pct), m(cur.value)),
                    &format!("Reported revenue up {}%", jn(pct)),
                    if change >= 0.5 { 0.7 } else { 0.6 },
                    format!("fin:{}:revenue:{}:up", cur.source, cur.period_end),
                    json!({ "change": jn(round3(change)), "direction": "growth" }),
                ));
            } else if change <= -0.1 {
                out.push(make(
                    format!("Revenue down {}% to {} ({year}, {place})", jn(-pct), m(cur.value)),
                    &format!("Reported revenue down {}%", jn(-pct)),
                    0.45,
                    format!("fin:{}:revenue:{}:down", cur.source, cur.period_end),
                    json!({ "change": jn(round3(change)), "direction": "decline" }),
                ));
            }
        }
        if cur.metric == "net_income" {
            if prev.value < 0.0 && cur.value > 0.0 {
                out.push(make(
                    format!("Turned profitable: {} profit after a {} loss ({year}, {place})", m(cur.value), m(prev.value)),
                    "Reported a profit after a loss",
                    0.6,
                    format!("fin:{}:net_income:{}:profit", cur.source, cur.period_end),
                    json!({ "direction": "growth" }),
                ));
            } else if prev.value > 0.0 && cur.value < 0.0 {
                out.push(make(
                    format!("Moved into a loss: {} ({year}, {place})", m(cur.value)),
                    "Reported a loss after a profit",
                    0.4,
                    format!("fin:{}:net_income:{}:loss", cur.source, cur.period_end),
                    json!({ "direction": "decline" }),
                ));
            }
        }
        if cur.metric == "net_assets" && prev.value >= 0.0 && cur.value < 0.0 {
            out.push(make(
                format!("Net liabilities of {} after positive net assets ({year}, {place})", m(-cur.value)),
                "Net assets turned negative",
                0.35,
                format!("fin:{}:net_assets:{}:negative", cur.source, cur.period_end),
                json!({ "direction": "decline" }),
            ));
        }
    }
    out
}

// ---------------------------------------------------------------- the stored figures (worker/src/intel-sources.ts)

pub async fn save_financials(q: &Tx, ws: &str, company: &str, figures: &[ReportedFigure]) -> Result<usize, DbError> {
    for f in figures {
        q.query(
            "insert into public.company_financials (workspace_id, company_id, source, metric, period_start, period_end, fiscal_year, value, currency, form, filed, concept, filing_id, source_url, observed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now())
       on conflict (company_id, source, metric, period_end, coalesce(period_start, '0001-01-01'::date)) do update set
         value = excluded.value, currency = excluded.currency, form = excluded.form, filed = excluded.filed, concept = excluded.concept,
         filing_id = excluded.filing_id, source_url = excluded.source_url, fiscal_year = excluded.fiscal_year, observed_at = now()
       where company_financials.filed is null or excluded.filed is null or excluded.filed >= company_financials.filed",
            &[
                json!(ws),
                json!(company),
                json!(f.source),
                json!(f.metric),
                json!(f.period_start),
                json!(f.period_end),
                f.fiscal_year.map(jn).unwrap_or(Value::Null),
                jn(f.value),
                json!(f.currency),
                json!(f.form.as_deref().map(|x| cut(x, 60))),
                json!(f.filed),
                json!(cut(&f.concept, 200)),
                json!(f.filing_id.as_deref().map(|x| cut(x, 100))),
                json!(cut(&f.source_url, 2000)),
            ],
        )
        .await?;
    }
    Ok(figures.len())
}

pub async fn stored_financials(q: &Tx, ws: &str, company: &str) -> Result<Vec<ReportedFigure>, DbError> {
    let rows = q
        .query(
            "select source, metric, period_start::text, period_end::text, value::text, currency, fiscal_year, form, filed::text, concept, filing_id, source_url
       from public.company_financials where workspace_id = $1 and company_id = $2 order by period_end",
            &[json!(ws), json!(company)],
        )
        .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let s = |k: &str| r[k].as_str().map(str::to_string);
            ReportedFigure {
                source: s("source").unwrap_or_default(),
                metric: s("metric").unwrap_or_default(),
                period_start: s("period_start"),
                period_end: s("period_end").unwrap_or_default(),
                value: num(r, "value"),
                currency: s("currency").unwrap_or_default(),
                fiscal_year: r["fiscal_year"].as_f64(),
                form: s("form"),
                filed: s("filed"),
                concept: s("concept").unwrap_or_default(),
                filing_id: s("filing_id"),
                source_url: s("source_url").unwrap_or_default(),
            }
        })
        .collect())
}
