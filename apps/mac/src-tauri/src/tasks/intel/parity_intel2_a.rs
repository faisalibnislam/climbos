//! intel2-A's parity checks with the TypeScript (its fixture: fixtures/intel2-a.json until it is merged into
//! intent-watch.json or watch-signals.json; written by apps/mac/src/engine/rust-task-parity.test.ts): the HTML
//! reader against htmlparser2's parseDocument and domutils, extract.ts, and the page helpers.

use std::collections::BTreeMap;

use serde_json::{json, Value};
use url::Url;

use super::extract::{
    clean_email, country_from_host, decode_cf_email, deobfuscate, extract_page, github_links_in, is_html, looks_client_rendered, looks_like_bot_wall, looks_like_name, normalise_country, normalise_page_text,
    normalise_phone, social_from_url, watch_pages_from_links, PageLink, Social,
};
use super::html::{parse_document, Dom, Kind, NodeId};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel2-a.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

fn tree(dom: &Dom, id: NodeId) -> Value {
    Value::Array(
        dom.children(id)
            .iter()
            .map(|&c| match dom.kind(c) {
                Kind::Text => json!(["#text", dom.data(c)]),
                Kind::Comment => json!(["#comment", dom.data(c)]),
                Kind::Directive => json!(["#pi", dom.name(c), dom.data(c)]),
                _ => json!([dom.name(c), dom.attrs(c).iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(), tree(dom, c)]),
            })
            .collect(),
    )
}

fn strs(v: &Value) -> Vec<&str> {
    v.as_array().unwrap().iter().map(|x| x.as_str().unwrap()).collect()
}

fn opt(s: Option<String>) -> Value {
    s.map(Value::String).unwrap_or(Value::Null)
}

fn links(v: &Value) -> Vec<PageLink> {
    v.as_array().unwrap().iter().map(PageLink::from_json).collect()
}

fn check(f: &Value, name: &str, run: impl Fn(&Value) -> Value) {
    for (i, c) in cases(f, name).iter().enumerate() {
        assert_eq!(run(&c["in"]), c["out"], "{name} case {i}: {}", c["in"]);
    }
}

#[test]
fn html_reader_matches_htmlparser2() {
    let f = fixture();
    check(&f, "parseTree", |i| {
        let dom = parse_document(i.as_str().unwrap());
        json!({ "tree": tree(&dom, dom.root()), "text": dom.text_content(dom.root()) })
    });
    check(&f, "elementsByTag", |i| {
        let dom = parse_document(i["html"].as_str().unwrap());
        let tag = i["tag"].as_str().unwrap();
        Value::Array(dom.get_elements_by_tag_name(tag, dom.root()).into_iter().map(|e| json!([dom.name(e), dom.text_content(e)])).collect())
    });
}

#[test]
fn extract_page_matches() {
    let f = fixture();
    check(&f, "extractPage", |i| extract_page(i["html"].as_str().unwrap(), i["url"].as_str().unwrap(), i["country"].as_str()).to_json());
}

#[test]
fn page_helpers_match() {
    let f = fixture();
    check(&f, "normalisePageText", |i| json!(normalise_page_text(i.as_str().unwrap())));
    check(&f, "watchPagesFromLinks", |i| watch_pages_from_links(&links(&i["links"]), &Url::parse(i["home"].as_str().unwrap()).unwrap()).to_json());
    check(&f, "isHtml", |i| {
        let headers: BTreeMap<String, String> = i["headers"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
        json!(is_html(&headers, i["body"].as_str().unwrap()))
    });
    check(&f, "looksLikeBotWall", |i| json!(looks_like_bot_wall(i["status"].as_u64().unwrap() as u16, i["html"].as_str().unwrap())));
    check(&f, "looksClientRendered", |i| looks_client_rendered(i.as_str().unwrap()).to_json());
    check(&f, "githubLinksIn", |i| {
        let l: Vec<PageLink> = i.as_array().unwrap().iter().map(|x| PageLink { href: x["href"].as_str().unwrap().into(), text: String::new() }).collect();
        json!(github_links_in(&l))
    });
}

#[test]
fn extract_helpers_match() {
    let f = fixture();
    check(&f, "cleanEmail", |i| Value::Array(strs(i).into_iter().map(|s| opt(clean_email(s))).collect()));
    check(&f, "deobfuscate", |i| Value::Array(strs(i).into_iter().map(|s| json!(deobfuscate(s))).collect()));
    check(&f, "decodeCfEmail", |i| Value::Array(strs(i).into_iter().map(|s| opt(decode_cf_email(s))).collect()));
    check(&f, "countryFromHost", |i| Value::Array(strs(i).into_iter().map(|s| opt(country_from_host(s))).collect()));
    check(&f, "normaliseCountry", |i| Value::Array(i.as_array().unwrap().iter().map(|s| opt(normalise_country(s.as_str()))).collect()));
    check(&f, "normalisePhone", |i| Value::Array(i.as_array().unwrap().iter().map(|x| opt(normalise_phone(x["raw"].as_str().unwrap(), x["country"].as_str()))).collect()));
    check(&f, "socialFromUrl", |i| Value::Array(strs(i).into_iter().map(|s| social_from_url(s).as_ref().map(Social::to_json).unwrap_or(Value::Null)).collect()));
    check(&f, "looksLikeName", |i| Value::Array(strs(i).into_iter().map(|s| opt(looks_like_name(s))).collect()));
}
