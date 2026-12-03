//! Parity with the TypeScript for job boards, Common Crawl and website discovery (fixtures/enrich-web.json).

use serde_json::{json, Value};

use super::commoncrawl::*;
use super::hiring::*;
use super::parity_tests::same;
use super::website::*;
use crate::tasks::intel::watch::AtsBoard;

fn jobs(j: Vec<crate::tasks::intel::watch::Job>) -> Value {
    json!(j.iter().map(job_json).collect::<Vec<_>>())
}

fn run(name: &str, i: &Value) -> Value {
    let st = |v: &Value| v.as_str().map(str::to_string);
    match name {
        "parseGreenhouse" => jobs(parse_greenhouse(&i["jobs"], &i["depts"])),
        "parseLever" => jobs(parse_lever(i)),
        "parseAshby" => jobs(parse_ashby(i)),
        "parseWorkable" => jobs(parse_workable(i)),
        "parseSmartRecruiters" => {
            let (j, total) = parse_smart_recruiters(i);
            json!({ "jobs": jobs(j), "total": total })
        }
        "parseRecruitee" => jobs(parse_recruitee(i)),
        "parsePersonioXml" => jobs(parse_personio_xml(i.as_str().unwrap())),
        "parseTeamtailorRss" => jobs(parse_teamtailor_rss(i.as_str().unwrap())),
        "parseWorkday" => {
            let (j, total) = parse_workday(i);
            json!({ "jobs": jobs(j), "total": total })
        }
        "parseBambooHr" => jobs(parse_bamboo_hr(i)),
        "parseBreezy" => jobs(parse_breezy(i)),
        "parsePinpoint" => jobs(parse_pinpoint(i)),
        "feedUrl" => json!(feed_url(&AtsBoard { provider: st(&i["provider"]).unwrap(), token: st(&i["token"]).unwrap(), url: st(&i["url"]).unwrap(), region: st(&i["region"]), tld: st(&i["tld"]) })),
        "decodeEntities" => json!(crate::tasks::intel::ats_boards::plain_text(i, 1500)),
        "parseCollinfo" => json!(parse_collinfo(i.as_str().unwrap()).unwrap()),
        "cdxQueryUrl" => json!(cdx_query_url(i["cdxApi"].as_str().unwrap(), i["domain"].as_str().unwrap())),
        "parseCdxLines" => json!(parse_cdx_lines(i.as_str().unwrap())),
        "pageKey" => json!(page_key(i.as_str().unwrap())),
        "ccDate" => json!(cc_date(i.as_str().unwrap())),
        "describeArchive" => json!(describe_archive(i)),
        "nameFromDomain" => json!(name_from_domain(i.as_str().unwrap())),
        "companyNameFromTitle" => json!(company_name_from_title(i["title"].as_str().unwrap(), i["domain"].as_str().unwrap(), i["place"].as_str())),
        "domainFromUrl" => json!(domain_from_url(i.as_str())),
        "websiteFromValue" => website_from_value(i.as_str()).map(|(w, d)| json!({ "website": w, "domain": d })).unwrap_or(Value::Null),
        "wikidataWebsiteQuery" => json!(wikidata_website_query(i["qid"].as_str(), i["name"].as_str())),
        "domainFromEmails" => json!(domain_from_emails(&i.as_array().unwrap().iter().map(|e| e.as_str().map(str::to_string)).collect::<Vec<_>>())),
        other => panic!("no Rust function for {other}"),
    }
}

#[test]
fn every_web_function_matches_typescript() {
    let f: Value = serde_json::from_str(include_str!("../fixtures/enrich-web.json")).unwrap();
    let mut bad = Vec::new();
    for (name, cases) in f.as_object().unwrap() {
        for c in cases.as_array().unwrap() {
            let got = run(name, &c["in"]);
            if !same(&got, &c["out"]) {
                bad.push(format!("{name}({})\n  got  {got}\n  want {}", c["in"], c["out"]));
            }
        }
    }
    assert!(bad.is_empty(), "{} differ:\n{}", bad.len(), bad.join("\n"));
}

#[test]
fn reads_a_warc_record() {
    let rec = b"WARC/1.0\r\nWARC-Type: response\r\nWARC-Target-URI: https://acme.test/\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: text/html; charset=windows-1252\r\nContent-Encoding: gzip\r\n\r\n<p>Caf\xe9</p>";
    let r = parse_warc_record(rec).unwrap();
    assert_eq!((r.status, r.target_uri.as_deref()), (200, Some("https://acme.test/")));
    assert!(r.headers.iter().all(|(k, _)| k != "content-encoding"));
    assert_eq!(decode_body(&r, None), "<p>Caf\u{e9}</p>");
    assert!(parse_warc_record(b"WARC/1.0\r\nWARC-Type: request\r\n\r\nx").unwrap_err().contains("request"));
}
