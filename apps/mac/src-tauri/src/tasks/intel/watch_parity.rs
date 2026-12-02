//! Parity with the TypeScript for the watches (fixtures/news-watch.json, job-boards.json, tenders.json and
//! mentions.json, written by apps/mac/src/engine/rust-task-parity.test.ts): every function here gives the
//! TypeScript's recorded answer for the same input.

use serde_json::{json, Value};

use super::feeds::{parse_feed, Feed};
use super::news::*;
use super::strings;

fn cases(f: &Value, name: &str) -> Vec<(Value, Value)> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing")).iter().map(|c| (c["in"].clone(), c["out"].clone())).collect()
}

fn check(name: &str, i: &Value, got: Value, want: &Value) {
    assert_eq!(&got, want, "{name}({i})");
}

fn opt_str(v: &Value) -> Option<&str> {
    v.as_str()
}

fn articles(v: &Value) -> Vec<NewsArticle> {
    v.as_array().unwrap().iter().map(NewsArticle::from_json).collect()
}

fn company(v: &Value) -> NewsCompany {
    NewsCompany::from_row(v, "id")
}

/// The signals as the TypeScript writes them (these detectors always set `eventAt`, null when unknown).
fn signals_json(s: &[super::signals::SignalDraft]) -> Value {
    json!(s
        .iter()
        .map(|x| {
            let mut v = x.to_json();
            if v.get("eventAt").is_none() {
                v["eventAt"] = Value::Null;
            }
            v
        })
        .collect::<Vec<_>>())
}

#[test]
fn news_watch_matches_the_typescript() {
    let f: Value = serde_json::from_str(include_str!("../fixtures/news-watch.json")).unwrap();
    for (i, o) in cases(&f, "filerKey") {
        check("filerKey", &i, json!(filer_key(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "newsQueryName") {
        check("newsQueryName", &i, json!(news_query_name(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "headlineNames") {
        check("headlineNames", &i, json!(headline_names(i["title"].as_str().unwrap(), i["name"].as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "classifyHeadline") {
        check("classifyHeadline", &i, json!(classify_headline(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "parseGdelt") {
        check("parseGdelt", &i, json!(parse_gdelt(i.as_str().unwrap()).iter().map(NewsArticle::to_json).collect::<Vec<_>>()), &o);
    }
    let num = |v: &Value| v.as_u64().map(|n| n as u32);
    for (i, o) in cases(&f, "gdeltUrl") {
        check("gdeltUrl", &i, json!(gdelt_url(i["name"].as_str().unwrap(), opt_str(&i["timespan"]), num(&i["max"]))), &o);
    }
    for (i, o) in cases(&f, "gdeltQueryUrl") {
        check("gdeltQueryUrl", &i, json!(gdelt_query_url(i["phrase"].as_str().unwrap(), opt_str(&i["timespan"]), num(&i["max"]))), &o);
    }
    for (i, o) in cases(&f, "newsDate") {
        check("newsDate", &i, json!(news_date(opt_str(&i["s"]), i["now"].as_f64().unwrap())), &o);
    }
    for (i, o) in cases(&f, "articleMatch") {
        check("articleMatch", &i, json!(article_match(&NewsArticle::from_json(&i["article"]), &company(&i["company"]), i["corroborated"].as_bool().unwrap())), &o);
    }
    for (i, o) in cases(&f, "newsSignals") {
        check("newsSignals", &i, signals_json(&news_signals(&articles(&i["articles"]), &company(&i["company"]), i["source"].as_str().unwrap(), i["now"].as_f64().unwrap())), &o);
    }
    for (i, o) in cases(&f, "unwrapGoogleLink") {
        check("unwrapGoogleLink", &i, json!(unwrap_google_link(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "alertArticles") {
        check("alertArticles", &i, json!(alert_articles(&Feed::from_json(&i)).iter().map(NewsArticle::to_json).collect::<Vec<_>>()), &o);
    }
    for (i, o) in cases(&f, "cleanAlertFeeds") {
        let (feeds, rejected) = clean_alert_feeds(&strings(&i));
        check("cleanAlertFeeds", &i, json!({ "feeds": feeds, "rejected": rejected }), &o);
    }
    for (i, o) in cases(&f, "parseFeed") {
        check("parseFeed", &i, parse_feed(i["xml"].as_str().unwrap(), i["url"].as_str().unwrap()).map(|f| f.to_json()).unwrap_or(Value::Null), &o);
    }
    for (i, o) in cases(&f, "signalsForCompanies") {
        let companies: Vec<NewsCompany> = i["companies"].as_array().unwrap().iter().map(company).collect();
        let got = signals_for_companies(&articles(&i["articles"]), &companies, i["source"].as_str().unwrap(), i["now"].as_f64().unwrap(), &i["extra"]);
        let mut m = serde_json::Map::new();
        for (id, s) in got {
            m.insert(id, signals_json(&s));
        }
        check("signalsForCompanies", &i, Value::Object(m), &o);
    }
}

#[test]
fn job_boards_match_the_typescript() {
    use super::boards::*;
    let f: Value = serde_json::from_str(include_str!("../fixtures/job-boards.json")).unwrap();
    let postings = |v: &Value| v.as_array().unwrap().iter().map(BoardPosting::from_json).collect::<Vec<_>>();
    let postings_json = |p: &[BoardPosting]| json!(p.iter().map(BoardPosting::to_json).collect::<Vec<_>>());
    for (i, o) in cases(&f, "legalNameKey") {
        check("legalNameKey", &i, json!(legal_name_key(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "parseRemoteOk") {
        let got = match parse_remote_ok(&i) {
            Ok(p) => postings_json(&p),
            Err(e) => json!({ "error": e.message }),
        };
        check("parseRemoteOk", &i, got, &o);
    }
    for (i, o) in cases(&f, "parseUsajobs") {
        check("parseUsajobs", &i, postings_json(&parse_usajobs(&i)), &o);
    }
    for (i, o) in cases(&f, "parseUsajobsKey") {
        check("parseUsajobsKey", &i, parse_usajobs_key(i.as_str()).map(|(e, k)| json!({ "email": e, "key": k })).unwrap_or(Value::Null), &o);
    }
    for (i, o) in cases(&f, "matchPostings") {
        let companies: Vec<BoardCompany> = i["companies"].as_array().unwrap().iter().map(BoardCompany::from_row).collect();
        let mut m = serde_json::Map::new();
        for (id, list) in match_postings(&postings(&i["postings"]), &companies) {
            m.insert(id, json!(list.iter().map(|(p, b)| json!({ "posting": p.to_json(), "byNameOnly": b })).collect::<Vec<_>>()));
        }
        check("matchPostings", &i, Value::Object(m), &o);
    }
    for (i, o) in cases(&f, "boardSignals") {
        let matches: Vec<(BoardPosting, bool)> = i["matches"].as_array().unwrap().iter().map(|m| (BoardPosting::from_json(&m["posting"]), m["byNameOnly"].as_bool().unwrap())).collect();
        check("boardSignals", &i, signals_json(&board_signals(&matches, i["at"].as_str().unwrap(), i["max"].as_u64().unwrap() as usize)), &o);
    }
    for (i, o) in cases(&f, "titleKey") {
        check("titleKey", &i, json!(title_key(i.as_str().unwrap())), &o);
    }
    let needs = |i: &Value| board_posts(&postings(&i["postings"])).iter().map(|p| rule_needs(p, i["employer"].as_str())).collect::<Vec<_>>();
    for (i, o) in cases(&f, "ruleJobNeeds") {
        check("ruleJobNeeds", &i, json!(needs(&i).iter().map(Needs::to_json).collect::<Vec<_>>()), &o);
    }
    for (i, o) in cases(&f, "needSignals") {
        check("needSignals", &i, signals_json(&need_signals(&needs(&i), i["at"].as_str().unwrap())), &o);
    }
}

#[test]
fn tenders_match_the_typescript() {
    use super::tenders::*;
    use super::words::intent_terms;
    let f: Value = serde_json::from_str(include_str!("../fixtures/tenders.json")).unwrap();
    let list = |t: Vec<Tender>| json!(t.iter().map(Tender::to_json).collect::<Vec<_>>());
    for (i, o) in cases(&f, "tenderDate") {
        check("tenderDate", &i, json!(tender_date(&i)), &o);
    }
    for (i, o) in cases(&f, "samSearchUrl") {
        check("samSearchUrl", &i, json!(sam_search_url(i["key"].as_str().unwrap(), i["from"].as_str().unwrap(), i["to"].as_str().unwrap(), i["page"].as_u64().unwrap() as u32)), &o);
    }
    for (i, o) in cases(&f, "parseSamGov") {
        check("parseSamGov", &i, list(parse_sam_gov(&i)), &o);
    }
    for (i, o) in cases(&f, "tedQuery") {
        check("tedQuery", &i, json!(ted_query(i["from"].as_str().unwrap(), &strings(&i["phrases"]))), &o);
    }
    for (i, o) in cases(&f, "parseTed") {
        check("parseTed", &i, list(parse_ted(&i)), &o);
    }
    for (i, o) in cases(&f, "parseFindATender") {
        check("parseFindATender", &i, list(parse_find_a_tender(&i)), &o);
    }
    for (i, o) in cases(&f, "parseContractsFinderOpen") {
        check("parseContractsFinderOpen", &i, list(parse_contracts_finder_open(&i)), &o);
    }
    let matched = |i: &Value| match_tender(&Tender::from_json(&i["tender"]), &intent_terms(&strings(&i["keywords"]), None));
    for (i, o) in cases(&f, "matchTender") {
        check("matchTender", &i, matched(&i).map(|m| json!({ "score": super::jn(m.score), "terms": m.terms, "reason": m.reason })).unwrap_or(Value::Null), &o);
    }
    for (i, o) in cases(&f, "buyerMatches") {
        let companies: Vec<(String, Vec<String>)> = i["companies"].as_array().unwrap().iter().map(|c| (c["id"].as_str().unwrap().to_string(), strings(&c["names"]))).collect();
        check("buyerMatches", &i, json!(buyer_matches(&Tender::from_json(&i["tender"]), &companies)), &o);
    }
    for (i, o) in cases(&f, "formatBudget") {
        check("formatBudget", &i, json!(format_budget(&(i["amount"].as_f64(), i["max"].as_f64(), i["currency"].as_str().map(str::to_string)))), &o);
    }
    for (i, o) in cases(&f, "tenderSignal") {
        check("tenderSignal", &i, signals_json(&[tender_signal(&Tender::from_json(&i["tender"]), matched(&i).as_ref())])[0].clone(), &o);
    }
    for (i, o) in cases(&f, "tenderFrom") {
        check("tenderFrom", &i, json!(tender_from(&i["cursor"], i["now"].as_f64().unwrap())), &o);
    }
    for (i, o) in cases(&f, "sameCompanyName") {
        check("sameCompanyName", &i, json!(same_company_name(&strings(&i["names"]), i["candidate"].as_str().unwrap())), &o);
    }
}

#[test]
fn mentions_match_the_typescript() {
    use super::mentions::*;
    use super::words::intent_terms;
    let f: Value = serde_json::from_str(include_str!("../fixtures/mentions.json")).unwrap();
    let terms = |i: &Value| intent_terms(&strings(&i["keywords"]), None);
    let now = |i: &Value| i["now"].as_f64().unwrap();
    for (i, o) in cases(&f, "afterDate") {
        check("afterDate", &i, json!(after_date(now(&i), i["days"].as_f64().unwrap())), &o);
    }
    for (i, o) in cases(&f, "companyMentionQueries") {
        let got: Vec<Value> = company_mention_queries(i["name"].as_str().unwrap(), now(&i)).iter().map(|q| json!({ "use": q.use_, "kind": q.kind, "query": q.query })).collect();
        check("companyMentionQueries", &i, json!(got), &o);
    }
    for (i, o) in cases(&f, "topicQueries") {
        let got: Vec<Value> = topic_queries(&strings(&i["competitors"]), &terms(&i), now(&i)).iter().map(|q| json!({ "platform": q.platform, "kind": q.kind, "topic": q.topic, "query": q.query })).collect();
        check("topicQueries", &i, json!(got), &o);
    }
    for (i, o) in cases(&f, "mentionUrlKey") {
        check("mentionUrlKey", &i, json!(mention_url_key(i.as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "namesCompany") {
        check("namesCompany", &i, json!(names_company(i["title"].as_str().unwrap(), i["snippet"].as_str().unwrap(), i["name"].as_str().unwrap())), &o);
    }
    for (i, o) in cases(&f, "companyMentionSignals") {
        let batches: Vec<Batch> = i["batches"].as_array().unwrap().iter().map(|b| Batch { use_: b["use"].as_str().unwrap().into(), query: b["query"].as_str().unwrap().into(), results: b["results"].as_array().unwrap().clone() }).collect();
        check("companyMentionSignals", &i, signals_json(&company_mention_signals(i["name"].as_str().unwrap(), &batches, now(&i), &terms(&i))), &o);
    }
    for (i, o) in cases(&f, "marketMentions") {
        let q = &i["query"];
        let leak = |s: &str| -> &'static str { Box::leak(s.to_string().into_boxed_str()) };
        let tq = TopicQuery { platform: leak(q["platform"].as_str().unwrap()), kind: leak(q["kind"].as_str().unwrap()), topic: q["topic"].as_str().unwrap().into(), query: q["query"].as_str().unwrap().into() };
        let got: Vec<Value> = market_mentions(&tq, i["results"].as_array().unwrap(), now(&i), &terms(&i)).iter().map(MarketMention::to_json).collect();
        check("marketMentions", &i, json!(got), &o);
    }
    for (i, o) in cases(&f, "competitorsToWatch") {
        let all: Vec<(String, String)> = i["all"].as_array().unwrap().iter().map(|c| (c["domain"].as_str().unwrap().into(), c["name"].as_str().unwrap().into())).collect();
        let got: Vec<Value> = competitors_to_watch(&i["monitor"], &all).iter().map(|(d, n)| json!({ "domain": d, "name": n })).collect();
        check("competitorsToWatch", &i, json!(got), &o);
    }
}
