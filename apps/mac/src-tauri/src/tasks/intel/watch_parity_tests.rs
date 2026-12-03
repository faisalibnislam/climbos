//! Parity with the TypeScript for intent_watch's detectors (fixtures/intent-watch.json, written by
//! apps/mac/src/engine/rust-task-parity.test.ts): the pure rules give the recorded answers, and the detectors make
//! the recorded requests (URL, method, headers) against the same fake answers and return the same signals.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::filings::{
    detect_director_changes, detect_npi_expansion, detect_sec_signals, filer_key, may_be_us_company, money, npi_kind_for, parse_form_d_xml, parse_sec_search, pick_filer, sec_search_url, tidy_name, us_state_of,
    valid_sec_user_agent, RegisterCompany,
};
use super::financials::{financial_signals, ix_number, parse_accounts_filings, parse_ixbrl_accounts, parse_sec_concept, read_ch_financials, read_sec_financials, ReportedFigure, CH_INFO, SEC_INFO};
use super::intent_watch::{applies, backoff_weeks, Target};
use super::registers::{abr_read, brreg_read, officer_hash, prh_read, recherche_read, register_changes, register_info, ChangeOpts, RegisterReading};
use super::signals::SignalDraft;
use super::watch_http::{Sleep, SourceClient};
use super::{date_parse, jn};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpRequest, HttpResponse};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intent-watch.json")).unwrap()
}

fn no_sleep() -> Sleep {
    Arc::new(|_| Box::pin(async {}))
}

/// Answers by the first key the URL contains (404 otherwise), as the TypeScript's fake fetch.
fn fake(answers: &Value) -> Arc<FakeHttp> {
    let list: Vec<(String, u16, String)> = answers.as_array().map(Vec::as_slice).unwrap_or(&[]).iter().map(|a| (a[0].as_str().unwrap().to_string(), a[1]["status"].as_u64().unwrap_or(200) as u16, a[1]["body"].as_str().unwrap_or("").to_string())).collect();
    FakeHttp::new(move |req: &HttpRequest| {
        let (status, body) = list.iter().find(|(k, _, _)| req.url.contains(k.as_str())).map(|(_, s, b)| (*s, b.clone())).unwrap_or((404, String::new()));
        Ok(HttpResponse { status, headers: vec![], body: body.into_bytes() })
    })
}

fn requests(http: &FakeHttp) -> Value {
    json!(http.requests().iter().map(|r| json!({ "url": r.url, "method": r.method, "headers": Value::Object(r.headers.iter().map(|(k, v)| (k.clone(), json!(v))).collect::<Map<_, _>>()) })).collect::<Vec<_>>())
}

fn recorded(http: &FakeHttp, r: Result<Value, String>) -> Value {
    match r {
        Ok(v) => json!({ "out": v, "requests": requests(http) }),
        Err(e) => json!({ "error": e, "requests": requests(http) }),
    }
}

fn signals(v: &[SignalDraft]) -> Value {
    json!(v.iter().map(SignalDraft::to_json).collect::<Vec<_>>())
}

fn figures(v: &[ReportedFigure]) -> Value {
    json!(v.iter().map(ReportedFigure::to_json).collect::<Vec<_>>())
}

fn now(v: &Value) -> f64 {
    date_parse(v.as_str().unwrap()).unwrap()
}

fn opt(v: &Value) -> Option<&str> {
    v.as_str()
}

fn run(name: &str, i: &Value) -> Value {
    tauri::async_runtime::block_on(async {
        match name {
            "filerKey" => json!(filer_key(i.as_str().unwrap())),
            "usStateOf" => json!(us_state_of(&RegisterCompany::from_json(i))),
            "parseSecSearch" => match parse_sec_search(i) {
                Ok(h) => json!(h.iter().map(|x| x.to_json()).collect::<Vec<_>>()),
                Err(e) => json!({ "error": e }),
            },
            "pickFiler" => pick_filer(&RegisterCompany::from_json(&i["company"]), &parse_sec_search(&i["hits"]).unwrap()).map(|(cik, c)| json!({ "cik": cik, "confidence": jn(c) })).unwrap_or(Value::Null),
            "money" => json!(money(i.as_f64().unwrap())),
            "secSearchUrl" => json!(sec_search_url(opt(&i["name"]), opt(&i["cik"]), &["D", "S-1", "8-K"], now(&i["now"]), 180.0)),
            "parseFormDXml" => parse_form_d_xml(i.as_str().unwrap()).map(|f| json!({ "industry": f.industry, "amountSold": f.amount_sold.map(jn), "offeringAmount": f.offering_amount.map(jn) })).unwrap_or(Value::Null),
            "detectSecSignals" => {
                let http = fake(&i["answers"]);
                let r = detect_sec_signals(http.as_ref(), &RegisterCompany::from_json(&i["company"]), "climbOS test@example.com", now(&i["now"]), || async {}).await;
                recorded(&http, r.map(|(s, cik)| json!({ "signals": signals(&s), "cik": cik })))
            }
            "detectDirectorChanges" => {
                let http = fake(&json!([["", i["answer"]]]));
                let r = detect_director_changes(http.as_ref(), i["number"].as_str().unwrap(), i["key"].as_str().unwrap(), now(&i["now"])).await;
                recorded(&http, r.map(|s| signals(&s)))
            }
            "detectNpiExpansion" => {
                let http = fake(&json!([["", i["answer"]]]));
                let r = detect_npi_expansion(http.as_ref(), &RegisterCompany::from_json(&i["company"]), &super::strings(&i["knownCities"]), now(&i["now"])).await;
                recorded(&http, r.map(|s| signals(&s)))
            }
            "readRegister" => {
                let http = fake(&i["answers"]);
                let reg = i["register"].as_str().unwrap();
                let client = SourceClient::new(register_info(reg), http.clone(), no_sleep(), super::watch_http::real_now());
                let id = i["id"].as_str().unwrap();
                let r = match reg {
                    "brreg" => brreg_read(&client, id).await,
                    "recherche_entreprises" => recherche_read(&client, id).await,
                    "prh" => prh_read(&client, id).await,
                    _ => abr_read(&client, id, i["guid"].as_str().unwrap()).await,
                };
                recorded(&http, r.map(|x| x.map(|x| x.to_json()).unwrap_or(Value::Null)).map_err(|e| e.message))
            }
            "registerChanges" => {
                let o = &i["opts"];
                let prev = (!i["prev"].is_null()).then(|| RegisterReading::from_json(&i["prev"]));
                let opts = ChangeOpts { source: o["source"].as_str().unwrap(), register: o["register"].as_str().unwrap(), register_id: o["registerId"].as_str().unwrap(), at: o["at"].as_str().unwrap(), brreg_roles: o["brreg"] == json!(true) };
                signals(&register_changes(prev.as_ref(), &RegisterReading::from_json(&i["next"]), &opts))
            }
            "officerHash" => json!(officer_hash(i[0].as_str().unwrap(), i[1].as_str().unwrap())),
            "parseSecConcept" => figures(&parse_sec_concept(&i["body"], i["metric"].as_str().unwrap(), i["cik"].as_str().unwrap())),
            "readSecFinancials" => {
                let http = fake(&i["answers"]);
                let client = SourceClient::new(SEC_INFO, http.clone(), no_sleep(), super::watch_http::real_now());
                let r = read_sec_financials(&client, i["cik"].as_str().unwrap(), i["ua"].as_str().unwrap(), now(&i["now"])).await;
                recorded(&http, r.map(|f| figures(&f)).map_err(|e| e.message))
            }
            "ixNumber" => ix_number(i["text"].as_str().unwrap(), opt(&i["format"]), opt(&i["scale"]), opt(&i["sign"])).map(jn).unwrap_or(Value::Null),
            "parseIxbrlAccounts" => {
                let m = &i["meta"];
                figures(&parse_ixbrl_accounts(i["html"].as_str().unwrap(), opt(&m["filingId"]), opt(&m["filed"]), opt(&m["form"]), m["url"].as_str().unwrap()))
            }
            "parseAccountsFilings" => json!(parse_accounts_filings(i).iter().map(|f| f.to_json()).collect::<Vec<_>>()),
            "readChFinancials" => {
                let http = fake(&i["answers"]);
                let client = SourceClient::new(CH_INFO, http.clone(), no_sleep(), super::watch_http::real_now());
                let r = read_ch_financials(&client, i["number"].as_str().unwrap(), i["key"].as_str().unwrap(), opt(&i["known"])).await;
                recorded(&http, r.map(|c| json!({ "figures": figures(&c.figures), "latest": c.latest.map(|l| l.to_json()), "format": c.format, "unchanged": c.unchanged })).map_err(|e| e.message))
            }
            "financialSignals" => {
                let figs: Vec<ReportedFigure> = i["figures"].as_array().unwrap().iter().map(ReportedFigure::from_json).collect();
                signals(&financial_signals(&figs, now(&i["now"])))
            }
            "applies" => json!(applies(i["detector"].as_str().unwrap(), &Target::from_row(&i["target"]))),
            "backoffWeeks" => jn(backoff_weeks(i.as_f64().unwrap())),
            "mayBeUsCompany" => json!(may_be_us_company(opt(&i["country"]), opt(&i["domain"]))),
            "validSecUserAgent" => json!(valid_sec_user_agent(i.as_str().unwrap())),
            "npiKindFor" => json!(npi_kind_for(i.as_str().unwrap())),
            "tidyName" => json!(tidy_name(i.as_str().unwrap())),
            other => panic!("no Rust function for {other}"),
        }
    })
}

/// Equal, with numbers compared to the last bit or two (serde_json reads some long decimals one unit off).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (x.as_f64().unwrap(), y.as_f64().unwrap());
            x == y || (x - y).abs() <= 1e-12 * x.abs().max(y.abs())
        }
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

/// The registers' and filings' functions in intent-watch.json.
const NAMES: &[&str] = &["filerKey", "usStateOf", "parseSecSearch", "pickFiler", "money", "secSearchUrl", "parseFormDXml", "detectSecSignals", "detectDirectorChanges", "detectNpiExpansion", "readRegister", "registerChanges", "officerHash", "parseSecConcept", "readSecFinancials", "ixNumber", "parseIxbrlAccounts", "parseAccountsFilings", "readChFinancials", "financialSignals", "applies", "backoffWeeks", "mayBeUsCompany", "validSecUserAgent", "npiKindFor", "tidyName"];

#[test]
fn intent_watch_detectors_match_the_typescript() {
    let f = fixture();
    let mut failures = Vec::new();
    // The file also holds native-intel2's detectors (parity_intel2_*.rs check those).
    for (name, cases) in f.as_object().unwrap().iter().filter(|(n, _)| NAMES.contains(&n.as_str())) {
        for c in cases.as_array().unwrap() {
            let got = run(name, &c["in"]);
            if !same(&got, &c["out"]) {
                failures.push(format!("{name}({})\n  rust: {got}\n  ts:   {}", super::cut(&c["in"].to_string(), 300), c["out"]));
            }
        }
    }
    assert!(failures.is_empty(), "{} differ:\n{}", failures.len(), failures.join("\n"));
}
