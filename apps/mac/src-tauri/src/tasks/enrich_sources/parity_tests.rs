//! Parity with the TypeScript (fixtures/enrich-sources.json, written by apps/mac/src/engine/rust-task-parity.test.ts):
//! every pure function the free public sources use gives the TypeScript's recorded answer for the same input.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::common::strings;
use super::*;
use crate::tasks::intel::feeds::Feed;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/enrich-sources.json")).unwrap()
}

/// Equal, numbers compared as numbers (1 and 1.0 are the same).
pub fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() < 1e-9,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn opt<'a>(v: &'a Value) -> Option<&'a Value> {
    (!v.is_null()).then_some(v)
}

fn arr(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}

fn feeds(v: &Value) -> Vec<Feed> {
    arr(v).iter().map(Feed::from_json).collect()
}

fn site_json(s: &SiteInfo) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("domain".into(), json!(s.domain));
    m.insert("homeUrl".into(), json!(s.home_url));
    m.insert("feeds".into(), json!(s.feeds));
    let mut pages = serde_json::Map::new();
    for (k, v) in &s.pages {
        pages.insert(k.clone(), json!(v));
    }
    m.insert("pages".into(), Value::Object(pages));
    m.insert("teamPeopleNow".into(), json!(s.team_people_now));
    m.insert("githubLinks".into(), json!(s.github_links));
    if let Some(c) = &s.company {
        m.insert("company".into(), c.clone());
    }
    Value::Object(m)
}

fn site_from(v: &Value) -> SiteInfo {
    let mut pages = BTreeMap::new();
    for (k, p) in v["pages"].as_object().cloned().unwrap_or_default() {
        pages.insert(k, p.as_str().map(str::to_string));
    }
    SiteInfo { domain: v["domain"].as_str().unwrap_or("").into(), home_url: v["homeUrl"].as_str().map(str::to_string), pages, github_links: strings(&v["githubLinks"]), company: opt(&v["company"]).cloned(), ..Default::default() }
}

fn run(name: &str, i: &Value) -> Value {
    match name {
        "dnsRules" => Value::Array(dns::rules().clone()),
        "detectDnsTools" => json!(dns::detect_dns_tools(&strings(&i["txt"]), &strings(&i["mx"]))),
        "spfDomains" => json!(dns::spf_domains(&strings(i))),
        "dnsHosts" => json!(dns::dns_hosts(i["domain"].as_str().unwrap(), &strings(&i["txt"]), &strings(&i["mx"]))),
        "dnsToolSignals" => {
            let prev = opt(&i["prev"]).map(strings);
            json!(dns::dns_tool_signals(prev.as_deref(), &arr(&i["tools"]), i["records"].as_u64().unwrap() as usize, i["at"].as_str().unwrap(), i["domain"].as_str().unwrap()))
        }
        "describeDnsTools" => json!(dns::describe_dns_tools(&arr(i))),
        "parseCrtSh" => match crtsh::parse_crtsh(i["body"].as_str().unwrap(), i["domain"].as_str().unwrap()) {
            Ok(v) => json!(v),
            Err(e) => json!({ "error": e }),
        },
        "subdomainMeaning" => crtsh::subdomain_meaning(i["name"].as_str().unwrap(), i["domain"].as_str().unwrap()).map(|(k, s, w)| json!({ "kind": k, "strength": s, "what": w })).unwrap_or(Value::Null),
        "crtShSignals" => {
            let prev = opt(&i["prev"]).map(|p| strings(&p["names"]));
            json!(crtsh::crtsh_signals(&arr(&i["names"]), prev.as_deref(), i["domain"].as_str().unwrap(), i["now"].as_f64().unwrap()))
        }
        "crtShState" => {
            let prev = opt(&i["prev"]).map(|p| strings(&p["names"]));
            crtsh::crtsh_state(&arr(&i["names"]), prev.as_deref(), i["at"].as_str().unwrap())
        }
        "describeCrtSh" => json!(crtsh::describe_crtsh(&arr(&i["names"]), i["fresh"].as_u64().unwrap() as usize)),
        "waybackDate" => json!(wayback::wayback_date(i.as_str().unwrap())),
        "cdxUrl" => json!(wayback::cdx_url(i["url"].as_str().unwrap(), i["now"].as_f64().unwrap())),
        "parseCdx" => json!(wayback::parse_cdx(i.as_str().unwrap()).unwrap()),
        "summariseCaptures" => wayback::summarise_captures(i["kind"].as_str().unwrap(), i["url"].as_str().unwrap(), &arr(&i["caps"])),
        "waybackSignals" => json!(wayback::wayback_signals(&arr(&i["histories"]), i["now"].as_f64().unwrap(), opt(&i["team"]))),
        "describeHistories" => json!(wayback::describe_histories(&arr(i))),
        "waybackState" => wayback::wayback_state(&arr(&i["histories"]), opt(&i["team"]), i["at"].as_str().unwrap()),
        "contentText" => wayback::content_text(i.as_str().unwrap()),
        "withoutSiteWide" => json!(wayback::without_site_wide(&i["page"], opt(&i["home"]))),
        "govNameKeys" => {
            let (strict, base) = gov::gov_name_keys(i.as_str().unwrap());
            json!({ "strict": strict, "base": base })
        }
        "sameCompanyName" => json!(gov::same_company_name(&strings(&i["names"]), i["candidate"].as_str().unwrap())),
        "govCountry" => json!(gov::gov_country(i.as_str())),
        "govNames" => json!(gov::gov_names(i["name"].as_str(), i["legalName"].as_str())),
        "parseUsRecipients" => json!(gov::parse_us_recipients(i)),
        "pickUsRecipient" => {
            let names = gov::gov_names(i["c"]["name"].as_str(), i["c"]["legalName"].as_str());
            gov::pick_us_recipient(&arr(&i["recipients"]), &names, i["c"]["country"].as_str()).map(|r| json!({ "recipient": { "name": r["name"], "uei": r["uei"], "amount": arr(&i["recipients"]).iter().find(|x| x["uei"] == r["uei"]).unwrap()["amount"] }, "match": r["match"] })).unwrap_or(Value::Null)
        }
        "parseUsAwards" => json!(gov::parse_us_awards(&i["body"], i["uei"].as_str().unwrap(), i["type"].as_str().unwrap(), i["match"].as_str().unwrap())),
        "usAwardsQuery" => gov::us_awards_query(i["uei"].as_str().unwrap(), i["type"].as_str().unwrap(), i["now"].as_f64().unwrap()),
        "parseContractsFinder" => {
            let names = gov::gov_names(i["c"]["name"].as_str(), i["c"]["legalName"].as_str());
            json!(gov::parse_contracts_finder(&i["body"], &names, i["c"]["country"].as_str()))
        }
        "formatAmount" => json!(gov::format_amount(i["amount"].as_f64(), i["currency"].as_str().unwrap())),
        "govSignals" => json!(gov::gov_signals(&arr(&i["awards"]), opt(&i["prev"]), i["now"].as_f64().unwrap())),
        "govState" => gov::gov_state(&arr(&i["awards"]), opt(&i["prev"]), Some(i["us"].clone()), i["at"].as_str().unwrap()),
        "describeGov" => {
            let checked = strings(&i["checked"]);
            let c: Vec<&str> = checked.iter().map(String::as_str).collect();
            json!(gov::describe_gov(&arr(&i["awards"]), &c, &i["us"]))
        }
        "githubCandidates" => json!(github::github_candidates(&strings(i))),
        "parseAccount" => github::parse_account(i),
        "parseRepos" => json!(github::parse_repos(i)),
        "contributorCount" => json!(github::contributor_count(i["status"].as_u64().unwrap() as u16, &i["body"], i["link"].as_str())),
        "accountIsCompany" => json!(github::account_is_company(&i["account"], &i["candidate"], i["company"]["domain"].as_str().unwrap(), i["company"]["name"].as_str())),
        "topLanguages" => json!(github::top_languages(&arr(i))),
        "summariseRepos" => github::summarise_repos(&i["account"], &arr(&i["repos"]), i["now"].as_f64().unwrap()),
        "githubSignals" => json!(github::github_signals(&i["r"], opt(&i["prev"]), i["now"].as_f64().unwrap())),
        "githubState" => github::github_state(&i["r"], opt(&i["prev"]), i["at"].as_str().unwrap()),
        "describeGitHub" => json!(github::describe_github(&i["r"], i["linked"].as_bool().unwrap())),
        "parseDomainStories" => json!(hackernews::parse_domain_stories(&i["body"], i["domain"].as_str().unwrap())),
        "launchName" => json!(hackernews::launch_name(i.as_str().unwrap())),
        "parseNamedLaunches" => json!(hackernews::parse_named_launches(&i["body"], &strings(&i["names"]))),
        "parseHiringThreads" => json!(hackernews::parse_hiring_threads(i)),
        "parseHiringPosts" => json!(hackernews::parse_hiring_posts(&i["body"], i["thread"]["id"].as_str().unwrap(), i["thread"]["title"].as_str().unwrap(), &strings(&i["company"]["names"]), i["company"]["domain"].as_str().unwrap())),
        "hackerNewsSignals" => json!(hackernews::hacker_news_signals(&i["r"], opt(&i["prev"]), i["now"].as_f64().unwrap())),
        "hackerNewsState" => hackernews::hacker_news_state(&i["r"], opt(&i["prev"]), i["at"].as_str().unwrap()),
        "describeHackerNews" => json!(hackernews::describe_hacker_news(i)),
        "feedLinksFromHtml" => json!(feeds::feed_links_from_html(i["html"].as_str().unwrap(), i["url"].as_str().unwrap())),
        "feedSignals" => json!(feeds::feed_signals(&feeds(&i["feeds"]), opt(&i["prev"]).map(|p| p["latest"].as_str()), i["now"].as_f64().unwrap())),
        "feedState" => feeds::feed_state(&feeds(&i["feeds"]), i["at"].as_str().unwrap()),
        "describeFeeds" => json!(feeds::describe_feeds(&feeds(i))),
        "siteInfoFromFacts" => site_json(&site_info_from_facts(&i["facts"], i["domain"].as_str().unwrap(), opt(&i["company"]).cloned())),
        "applies" => json!(company::applies(i["id"].as_str().unwrap(), &site_from(&i["site"]))),
        other => panic!("no Rust function for {other}"),
    }
}

#[test]
fn every_source_function_matches_typescript() {
    let f = fixture();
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
