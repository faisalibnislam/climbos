//! Parity with the TypeScript (fixtures/company-profile.json and profile-suggest.json, written by
//! apps/mac/src/engine/rust-task-parity.test.ts): every function gives the TypeScript's recorded answer.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::clean::{clean_field, clean_profile};
use super::evidence::{find_quote, loose_text, snippet};
use super::models::{grounded, parse_qwen_profile, qwen_text, summary_shape};
use super::pages::{link_kind, pick_profile_links, profile_page};
use super::profile::{merge_profile_fields, profile_fresh, ByMethod};
use super::rules::rule_profile;
use super::suggest::{already_in_profile, dedupe, parse_model_suggestions, rules_suggest, sentence_around, snippet_in, source_from_html, suggestion_prompt, SourcePage, Suggestion, PASTED_URL};
use super::types::{Fields, ProfilePage};
use crate::tasks::leads::page_facts::{basics_json, is_html, looks_like_bot_wall, page_basics, PageLink};

fn fixture(name: &str) -> Value {
    serde_json::from_str(match name {
        "cp" => include_str!("../fixtures/company-profile.json"),
        _ => include_str!("../fixtures/profile-suggest.json"),
    })
    .unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}

fn cp_pages(f: &Value) -> Vec<ProfilePage> {
    cases(f, "profilePage").iter().map(|c| profile_page(s(&c["in"]["url"]), s(&c["in"]["html"]), s(&c["in"]["kind"])).0).collect()
}

fn sp_pages(i: &Value) -> Vec<SourcePage> {
    let mut p: Vec<SourcePage> = i["html"].as_array().unwrap().iter().map(|x| source_from_html(s(&x[0]), s(&x[1]))).collect();
    p.push(SourcePage { url: PASTED_URL.into(), text: s(&i["pasted"]).into(), lang: None, title: None });
    p
}

fn page_json(p: &ProfilePage, links: &[PageLink]) -> Value {
    let mut v = serde_json::to_value(p).unwrap();
    v["links"] = json!(links);
    v
}

#[test]
fn company_profile_matches_typescript() {
    let f = fixture("cp");
    let pages = cp_pages(&f);
    for c in cases(&f, "pageBasics") {
        assert_eq!(basics_json(&page_basics(s(&c["in"]["html"]), s(&c["in"]["url"]))), c["out"], "pageBasics({})", c["in"]["url"]);
    }
    for c in cases(&f, "profilePage") {
        let (p, links) = profile_page(s(&c["in"]["url"]), s(&c["in"]["html"]), s(&c["in"]["kind"]));
        assert_eq!(page_json(&p, &links), c["out"], "profilePage({})", c["in"]["url"]);
    }
    for c in cases(&f, "linkKind") {
        assert_eq!(json!(link_kind(s(&c["in"]["href"]), s(&c["in"]["text"]))), c["out"], "linkKind({})", c["in"]);
    }
    for c in cases(&f, "pickProfileLinks") {
        let links: Vec<PageLink> = c["in"]["links"].as_array().unwrap().iter().map(|l| PageLink { href: s(&l["href"]).into(), text: s(&l["text"]).into() }).collect();
        let got: Vec<Value> = pick_profile_links(&links, &url::Url::parse(s(&c["in"]["home"])).unwrap(), c["in"]["max"].as_u64().unwrap() as usize).into_iter().map(|(u, k)| json!({ "url": u, "kind": k })).collect();
        assert_eq!(json!(got), c["out"]);
    }
    for c in cases(&f, "looseText") {
        assert_eq!(json!(loose_text(s(&c["in"]))), c["out"], "looseText({})", c["in"]);
    }
    for c in cases(&f, "snippet") {
        let i = &c["in"];
        assert_eq!(json!(snippet(s(&i["line"]), i["start"].as_u64().unwrap() as usize, i["end"].as_u64().map(|e| e as usize))), c["out"], "snippet({i})");
    }
    for c in cases(&f, "findQuote") {
        let lines: Vec<String> = c["in"]["lines"].as_array().unwrap().iter().map(|l| s(l).to_string()).collect();
        assert_eq!(json!(find_quote(&lines, s(&c["in"]["quote"]))), c["out"], "findQuote({})", c["in"]);
    }
    for c in cases(&f, "ruleProfile") {
        assert_eq!(json!(rule_profile(&pages).0), c["out"], "ruleProfile");
    }
    for c in cases(&f, "mergeProfileFields") {
        let qwen: Fields = serde_json::from_value(c["in"]["qwen"].clone()).unwrap();
        let (fields, held) = merge_profile_fields(&ByMethod { rules: Some(rule_profile(&pages).0), qwen: Some(qwen), ..Default::default() });
        assert_eq!(json!({ "fields": fields, "held": held }), c["out"], "mergeProfileFields");
    }
    for c in cases(&f, "qwenText") {
        assert_eq!(json!(qwen_text(&pages, c["in"]["max"].as_u64().unwrap() as usize)), c["out"], "qwenText({})", c["in"]["max"]);
    }
    for c in cases(&f, "parseQwenProfile") {
        assert_eq!(json!(parse_qwen_profile(&c["in"]["raw"], &pages, s(&c["in"]["model"]))), c["out"], "parseQwenProfile({})", c["in"]["raw"]);
    }
    for c in cases(&f, "grounded") {
        assert_eq!(json!(grounded(s(&c["in"]["summary"]), &pages, 0.5)), c["out"], "grounded({})", c["in"]["summary"]);
    }
    for c in cases(&f, "summaryShape") {
        assert_eq!(json!(summary_shape(s(&c["in"]["text"]), &pages)), c["out"], "summaryShape({})", c["in"]["text"]);
    }
    for c in cases(&f, "profileFresh") {
        let now = crate::tasks::intel::sources::js_date(s(&c["in"]["now"])).unwrap();
        assert_eq!(json!(profile_fresh(&c["in"]["p"], now, 30.0)), c["out"], "profileFresh({})", c["in"]["p"]);
    }
    for c in cases(&f, "isHtml") {
        let headers: BTreeMap<String, String> = serde_json::from_value(c["in"]["headers"].clone()).unwrap();
        assert_eq!(json!(is_html(&headers, s(&c["in"]["body"]))), c["out"], "isHtml({})", c["in"]);
    }
    for c in cases(&f, "looksLikeBotWall") {
        assert_eq!(json!(looks_like_bot_wall(c["in"]["status"].as_u64().unwrap() as u16, s(&c["in"]["html"]))), c["out"]);
    }
}

#[test]
fn profile_suggest_matches_typescript() {
    let f = fixture("sp");
    for c in cases(&f, "sourceFromHtml") {
        assert_eq!(serde_json::to_value(source_from_html(s(&c["in"]["url"]), s(&c["in"]["html"]))).unwrap(), c["out"], "sourceFromHtml({})", c["in"]["url"]);
    }
    for c in cases(&f, "rulesSuggest") {
        assert_eq!(serde_json::to_value(rules_suggest(&sp_pages(&c["in"]))).unwrap(), c["out"], "rulesSuggest");
    }
    for c in cases(&f, "suggestionPrompt") {
        assert_eq!(json!(suggestion_prompt(&sp_pages(&c["in"]), c["in"]["max"].as_u64().unwrap() as usize)), c["out"], "suggestionPrompt({})", c["in"]["max"]);
    }
    for c in cases(&f, "parseModelSuggestions") {
        let (kept, dropped) = parse_model_suggestions(&c["in"]["raw"], &sp_pages(&c["in"]), s(&c["in"]["method"]));
        assert_eq!(json!({ "kept": kept, "dropped": dropped }), c["out"], "parseModelSuggestions");
    }
    for c in cases(&f, "sentenceAround") {
        assert_eq!(json!(sentence_around(s(&c["in"]["text"]), c["in"]["at"].as_u64().unwrap() as usize, 220)), c["out"], "sentenceAround({})", c["in"]["at"]);
    }
    for c in cases(&f, "snippetIn") {
        let pages: Vec<SourcePage> = c["in"]["pages"].as_array().unwrap().iter().map(|p| SourcePage { url: s(&p[0]).into(), text: s(&p[1]).into(), lang: None, title: None }).collect();
        let got = snippet_in(s(&c["in"]["snippet"]), &pages, c["in"]["url"].as_str()).map(|p| p.url.clone());
        assert_eq!(json!(got), c["out"], "snippetIn({})", c["in"]);
    }
    for c in cases(&f, "cleanField") {
        assert_eq!(clean_field(s(&c["in"]["field"]), &c["in"]["value"]), c["out"], "cleanField({})", c["in"]);
    }
    for c in cases(&f, "cleanProfile") {
        assert_eq!(clean_profile(&c["in"]), c["out"], "cleanProfile({})", c["in"]);
    }
    for c in cases(&f, "alreadyInProfile") {
        let sug = Suggestion { field: s(&c["in"]["s"]["field"]).into(), value: c["in"]["s"]["value"].clone(), source: super::suggest::Source { url: String::new(), snippet: String::new() }, method: "rules".into(), confidence: 0.0 };
        assert_eq!(json!(already_in_profile(&clean_profile(&c["in"]["profile"]), &sug)), c["out"], "alreadyInProfile({})", c["in"]["s"]);
    }
    for c in cases(&f, "dedupe") {
        let list: Vec<Suggestion> = serde_json::from_value(c["in"].clone()).unwrap();
        assert_eq!(serde_json::to_value(dedupe(&list)).unwrap(), c["out"], "dedupe");
    }
}
