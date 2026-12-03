//! intel2-C's parity checks with the TypeScript (its fixture: fixtures/intel2-c.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): the DNS,
//! crt.sh, government award and Hacker News sources' parsers, signals and states, and the companies.tech merges.

use serde_json::{json, Value};

use super::free_sources::{merge_dns_tech, merge_github_tech};
use super::signals::SignalDraft;
use super::src_crtsh::{crt_sh_signals, crt_sh_state, parse_crt_sh, subdomain_meaning, CertName};
use super::src_dns::{detect_dns_tools, dns_hosts, dns_tool_signals, spf_domains, DnsRecords, DnsTool};
use super::src_gov::{
    format_amount, gov_country, gov_name_keys, gov_names, gov_signals, gov_state, parse_contracts_finder, parse_us_awards, parse_us_recipients, pick_us_recipient, us_awards_query, GovAward, GovCompany, UsRecipient,
};
use super::src_hn::{hacker_news_signals, hacker_news_state, launch_name, on_domain, parse_domain_stories, parse_hiring_posts, parse_hiring_threads, parse_named_launches, HnReading, HnThread};
use super::strings;

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-c.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

/// Values with null object keys left out on both sides (the TypeScript leaves unset keys out).
fn plain(v: &Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(o.iter().filter(|(_, x)| !x.is_null()).map(|(k, x)| (k.clone(), plain(x))).collect()),
        Value::Array(a) => Value::Array(a.iter().map(plain).collect()),
        other => other.clone(),
    }
}

fn check(name: &str, input: &Value, got: Value, want: &Value) {
    assert_eq!(plain(&got), plain(want), "{name}({input})");
}

fn sigs(list: &[SignalDraft]) -> Value {
    Value::Array(list.iter().map(SignalDraft::to_json).collect())
}

fn list<T>(xs: &[T], f: impl Fn(&T) -> Value) -> Value {
    Value::Array(xs.iter().map(f).collect())
}

fn prev(v: &Value) -> Option<&Value> {
    (!v.is_null()).then_some(v)
}

#[test]
fn crt_sh_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "parseCrtSh") {
        let i = &c["in"];
        let got = match parse_crt_sh(i["body"].as_str().unwrap(), i["domain"].as_str().unwrap()) {
            Ok(names) => list(&names, CertName::to_json),
            Err(e) => json!({ "error": e }),
        };
        check("parseCrtSh", i, got, &c["out"]);
    }
    for c in cases(&f, "subdomainMeaning") {
        let got: Vec<Value> = c["in"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| subdomain_meaning(x["name"].as_str().unwrap(), x["domain"].as_str().unwrap()).map(|(kind, strength, what)| json!({ "kind": kind, "strength": strength, "what": what })).unwrap_or(Value::Null))
            .collect();
        assert_eq!(json!(got), c["out"], "subdomainMeaning");
    }
    let names = |v: &Value| v.as_array().unwrap().iter().map(CertName::from_json).collect::<Vec<_>>();
    for c in cases(&f, "crtShSignals") {
        let i = &c["in"];
        check("crtShSignals", i, sigs(&crt_sh_signals(&names(&i["names"]), prev(&i["prev"]), i["domain"].as_str().unwrap(), i["now"].as_f64().unwrap())), &c["out"]);
    }
    for c in cases(&f, "crtShState") {
        let i = &c["in"];
        check("crtShState", i, crt_sh_state(&names(&i["names"]), prev(&i["prev"]), i["at"].as_str().unwrap()), &c["out"]);
    }
}

#[test]
fn dns_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "spfDomains") {
        check("spfDomains", &c["in"], json!(spf_domains(&strings(&c["in"]))), &c["out"]);
    }
    for c in cases(&f, "detectDnsTools") {
        check("detectDnsTools", &c["in"], list(&detect_dns_tools(&DnsRecords::from_json(&c["in"])), DnsTool::to_json), &c["out"]);
    }
    for c in cases(&f, "dnsHosts") {
        let i = &c["in"];
        check("dnsHosts", i, json!(dns_hosts(i["domain"].as_str().unwrap(), &DnsRecords::from_json(i))), &c["out"]);
    }
    for c in cases(&f, "dnsToolSignals") {
        let i = &c["in"];
        let before = (!i["prev"].is_null()).then(|| strings(&i["prev"]));
        let tools: Vec<DnsTool> = i["tools"].as_array().unwrap().iter().map(DnsTool::from_json).collect();
        let got = dns_tool_signals(before.as_deref(), &tools, i["records"].as_u64().unwrap() as usize, i["at"].as_str().unwrap(), i["domain"].as_str().unwrap());
        check("dnsToolSignals", i, sigs(&got), &c["out"]);
    }
    for c in cases(&f, "mergeDnsTech") {
        let i = &c["in"];
        check("mergeDnsTech", i, json!(merge_dns_tech(i["tech"].as_array().unwrap(), i["dns"].as_array().unwrap())), &c["out"]);
    }
    for c in cases(&f, "mergeGithubTech") {
        let i = &c["in"];
        check("mergeGithubTech", i, json!(merge_github_tech(i["tech"].as_array().unwrap(), i["github"].as_array().unwrap())), &c["out"]);
    }
}

#[test]
fn government_award_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "govNameKeys") {
        let got: Vec<Value> = strings(&c["in"]).iter().map(|n| gov_name_keys(n)).map(|(strict, base)| json!({ "strict": strict, "base": base })).collect();
        check("govNameKeys", &c["in"], json!(got), &c["out"]);
    }
    for c in cases(&f, "govNames") {
        let got: Vec<Value> = c["in"].as_array().unwrap().iter().map(|x| json!(gov_names(x["name"].as_str(), x["legalName"].as_str()))).collect();
        check("govNames", &c["in"], json!(got), &c["out"]);
    }
    for c in cases(&f, "govCountry") {
        let got: Vec<Value> = c["in"].as_array().unwrap().iter().map(|x| json!(gov_country(x.as_str()))).collect();
        check("govCountry", &c["in"], json!(got), &c["out"]);
    }
    for c in cases(&f, "parseUsRecipients") {
        check("parseUsRecipients", &c["in"], list(&parse_us_recipients(&c["in"]), UsRecipient::to_json), &c["out"]);
    }
    for c in cases(&f, "pickUsRecipient") {
        let i = &c["in"];
        let recipients: Vec<UsRecipient> = i["recipients"].as_array().unwrap().iter().map(UsRecipient::from_json).collect();
        let got = pick_us_recipient(&recipients, &GovCompany::from_json(&i["company"])).map(|(r, m)| json!({ "recipient": r.to_json(), "match": m })).unwrap_or(Value::Null);
        check("pickUsRecipient", i, got, &c["out"]);
    }
    for c in cases(&f, "parseUsAwards") {
        let i = &c["in"];
        let got = parse_us_awards(&i["body"], i["uei"].as_str().unwrap(), i["type"].as_str().unwrap(), i["match"].as_str().unwrap());
        check("parseUsAwards", i, list(&got, GovAward::to_json), &c["out"]);
    }
    for c in cases(&f, "usAwardsQuery") {
        let i = &c["in"];
        check("usAwardsQuery", i, us_awards_query(i["uei"].as_str().unwrap(), i["type"].as_str().unwrap(), i["now"].as_f64().unwrap()), &c["out"]);
    }
    for c in cases(&f, "parseContractsFinder") {
        let i = &c["in"];
        check("parseContractsFinder", i, list(&parse_contracts_finder(&i["body"], &GovCompany::from_json(&i["company"])), GovAward::to_json), &c["out"]);
    }
    for c in cases(&f, "formatAmount") {
        let got: Vec<Value> = c["in"].as_array().unwrap().iter().map(|p| json!(format_amount(p[0].as_f64(), p[1].as_str().unwrap()))).collect();
        check("formatAmount", &c["in"], json!(got), &c["out"]);
    }
    let awards = |v: &Value| v.as_array().unwrap().iter().map(GovAward::from_json).collect::<Vec<_>>();
    for c in cases(&f, "govSignals") {
        let i = &c["in"];
        check("govSignals", i, sigs(&gov_signals(&awards(&i["awards"]), prev(&i["prev"]), i["now"].as_f64().unwrap())), &c["out"]);
    }
    for c in cases(&f, "govState") {
        let i = &c["in"];
        // `us` absent is the TypeScript's undefined (left out); null is kept.
        let got = gov_state(&awards(&i["awards"]), prev(&i["prev"]), i.get("us"), i["at"].as_str().unwrap());
        assert_eq!(got, c["out"], "govState({i})");
    }
}

#[test]
fn hacker_news_rules_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "onDomain") {
        let got: Vec<bool> = c["in"].as_array().unwrap().iter().map(|x| on_domain(x["url"].as_str(), x["domain"].as_str().unwrap())).collect();
        check("onDomain", &c["in"], json!(got), &c["out"]);
    }
    for c in cases(&f, "parseDomainStories") {
        let i = &c["in"];
        check("parseDomainStories", i, list(&parse_domain_stories(&i["body"], i["domain"].as_str().unwrap()), |s| s.to_json()), &c["out"]);
    }
    for c in cases(&f, "launchName") {
        let got: Vec<Value> = strings(&c["in"]).iter().map(|t| json!(launch_name(t))).collect();
        check("launchName", &c["in"], json!(got), &c["out"]);
    }
    for c in cases(&f, "parseNamedLaunches") {
        let i = &c["in"];
        check("parseNamedLaunches", i, list(&parse_named_launches(&i["body"], &strings(&i["names"])), |s| s.to_json()), &c["out"]);
    }
    for c in cases(&f, "parseHiringThreads") {
        let got = list(&parse_hiring_threads(&c["in"]), |t| json!({ "id": t.id, "title": t.title, "createdAt": t.created_at }));
        check("parseHiringThreads", &c["in"], got, &c["out"]);
    }
    for c in cases(&f, "parseHiringPosts") {
        let i = &c["in"];
        let thread = HnThread { id: i["thread"]["id"].as_str().unwrap().into(), title: i["thread"]["title"].as_str().unwrap().into(), created_at: String::new() };
        let got = parse_hiring_posts(&i["body"], &thread, &strings(&i["names"]), i["domain"].as_str().unwrap());
        check("parseHiringPosts", i, list(&got, |p| p.to_json()), &c["out"]);
    }
    for c in cases(&f, "hackerNewsSignals") {
        let i = &c["in"];
        check("hackerNewsSignals", i, sigs(&hacker_news_signals(&HnReading::from_json(&i["reading"]), prev(&i["prev"]), i["now"].as_f64().unwrap())), &c["out"]);
    }
    for c in cases(&f, "hackerNewsState") {
        let i = &c["in"];
        check("hackerNewsState", i, hacker_news_state(&HnReading::from_json(&i["reading"]), prev(&i["prev"]), i["at"].as_str().unwrap()), &c["out"]);
    }
}
