//! Parity with the TypeScript (fixtures/enrich-people.json, enrich-website.json and enrich-persist.json, written by
//! apps/mac/src/engine/rust-task-parity.test.ts): each function gives the TypeScript's recorded answer.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::emails::*;
use super::extract::*;
use super::people::{match_email_to_person, merge_dns_tech, name_from_address, CompanyEnrichment, FoundPerson};
use super::persist::{enrichment_sentence, merge_facts, plan_enrichment_write, site_topic_text};
use super::profile_search::{fold, pick_profile};
use super::verify::EmailCheck;
use super::{jn, EmailFinding, StepLog};
use crate::tasks::intel::fit::ScoreProfile;
use crate::tasks::intel::search::SearchResult;

fn fixture(name: &str) -> Value {
    let text = match name {
        "people" => include_str!("../fixtures/enrich-people.json"),
        "website" => include_str!("../fixtures/enrich-website.json"),
        _ => include_str!("../fixtures/enrich-persist.json"),
    };
    serde_json::from_str(text).unwrap()
}

/// Equal, numbers within a rounding error.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64().unwrap() - y.as_f64().unwrap()).abs() < 1e-9,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| same(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn check(f: &Value, name: &str, run: impl Fn(&Value) -> Value) {
    for c in f[name].as_array().unwrap_or_else(|| panic!("{name} missing")) {
        let got = run(&c["in"]);
        assert!(same(&got, &c["out"]), "{name}({})\n got: {got}\nwant: {}", c["in"], c["out"]);
    }
}

fn so(v: &Value) -> Option<&str> {
    v.as_str()
}

#[test]
fn people_rules_match_typescript() {
    let f = fixture("people");
    check(&f, "classifyEmail", |i| json!(classify_email(i.as_str().unwrap())));
    check(&f, "normaliseNamePart", |i| json!(normalise_name_part(i.as_str().unwrap())));
    check(&f, "shapesFor", |i| json!(shapes_for(i.as_str().unwrap())));
    check(&f, "splitName", |i| split_name(i.as_str().unwrap()).map(|n| n.to_json()).unwrap_or(Value::Null));
    check(&f, "seniorityOf", |i| json!(seniority_of(so(i))));
    check(&f, "hostOf", |i| json!(host_of(i.as_str().unwrap())));
    check(&f, "patternsMatching", |i| json!(patterns_matching(i["first"].as_str().unwrap(), so(&i["last"]), i["email"].as_str().unwrap())));
    check(&f, "inferEmailPattern", |i| {
        let pairs: Vec<(String, String)> = i["pairs"].as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap().into(), p["email"].as_str().unwrap().into())).collect();
        let loose: Vec<String> = super::strs(&i["loose"]);
        infer_email_pattern(&pairs, i["domain"].as_str().unwrap(), &loose).map(|p| p.to_json()).unwrap_or(Value::Null)
    });
    check(&f, "candidateEmails", |i| {
        let inferred = InferredPattern::from_json(&i["inferred"]);
        let out = candidate_emails(i["first"].as_str().unwrap(), so(&i["last"]), i["domain"].as_str().unwrap(), inferred.as_ref(), i["max"].as_u64().unwrap() as usize);
        Value::Array(out.into_iter().map(|(a, p, c)| json!({ "address": a, "pattern": p, "confidence": jn(c) })).collect())
    });
    check(&f, "nameFromAddress", |i| json!(name_from_address(i.as_str().unwrap())));
    check(&f, "matchEmailToPerson", |i| {
        let m = match_email_to_person(&super::strs(&i["people"]), &super::strs(&i["emails"]));
        Value::Array(m.into_iter().map(|(n, e)| json!([n, e])).collect())
    });
    check(&f, "cleanEmail", |i| json!(clean_email(i.as_str().unwrap())));
    check(&f, "deobfuscate", |i| json!(deobfuscate(i.as_str().unwrap())));
    check(&f, "normalisePhone", |i| json!(normalise_phone(i["raw"].as_str().unwrap(), so(&i["country"]))));
    check(&f, "socialFromUrl", |i| social_from_url(i.as_str().unwrap()).map(|s| s.to_json()).unwrap_or(Value::Null));
    check(&f, "looksLikeName", |i| json!(looks_like_name(i.as_str().unwrap())));
    check(&f, "fold", |i| json!(fold(i.as_str().unwrap())));
    check(&f, "pickProfile", |i| {
        let results: Vec<SearchResult> = i["results"].as_array().unwrap().iter().map(SearchResult::from_json).collect();
        pick_profile(&results, i["first"].as_str().unwrap(), so(&i["last"]), so(&i["name"]), so(&i["domain"])).map(|m| m.to_json()).unwrap_or(Value::Null)
    });
    check(&f, "parseReacherKey", |i| {
        super::reacher::parse_reacher_key(so(i))
            .map(|c| {
                let mut v = json!({ "baseUrl": c.base_url });
                if let Some(s) = c.secret {
                    v["secret"] = json!(s);
                }
                v
            })
            .unwrap_or(Value::Null)
    });
    check(&f, "hunterStatus", |i| json!(super::providers::hunter_status(so(i))));
    check(&f, "providerStatus", |i| json!(super::providers::provider_status(so(&i["status"]), so(&i["result"]))));
    check(&f, "betterContactCacheKey", |i| {
        let r = super::bettercontact::BcRequest {
            key: i["key"].as_str().unwrap().into(),
            email: i["email"] == json!(true),
            phone: i["phone"] == json!(true),
            input: super::bettercontact::BcInput {
                first_name: i["input"]["firstName"].as_str().unwrap().into(),
                last_name: i["input"]["lastName"].as_str().unwrap().into(),
                company_name: so(&i["input"]["companyName"]).map(str::to_string),
                company_domain: so(&i["input"]["companyDomain"]).map(str::to_string),
                linkedin_url: so(&i["input"]["linkedinUrl"]).map(str::to_string),
            },
        };
        json!(super::bettercontact::cache_key(&r))
    });
    check(&f, "describeArchive", |i| json!(super::people::describe_archive(i)));
    check(&f, "mergeDnsTech", |i| Value::Array(merge_dns_tech(i["tech"].as_array().unwrap(), i["dns"].as_array().unwrap())));
}

#[test]
fn website_rules_match_typescript() {
    let f = fixture("website");
    check(&f, "extractPage", |i| extract_page(i["html"].as_str().unwrap(), i["url"].as_str().unwrap(), so(&i["country"])).to_json());
    let headers = |v: &Value| -> BTreeMap<String, String> { v.as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect() };
    check(&f, "detectTech", |i| Value::Array(super::tech::detect_tech(i["html"].as_str().unwrap(), &headers(&i["headers"])).into_iter().map(|(n, c)| json!({ "name": n, "category": c })).collect()));
    check(&f, "feedLinksFromHtml", |i| json!(super::website::feed_links_from_html(i["html"].as_str().unwrap(), i["url"].as_str().unwrap())));
    check(&f, "isHtml", |i| json!(super::website::is_html(&headers(&i["headers"]), i["body"].as_str().unwrap())));
    check(&f, "looksLikeBotWall", |i| json!(super::website::looks_like_bot_wall(i["status"].as_u64().unwrap() as u16, i["html"].as_str().unwrap())));
}

fn person_of(v: &Value) -> FoundPerson {
    let s = |k: &str| v[k].as_str().map(str::to_string);
    FoundPerson {
        name: s("name").unwrap(),
        first_name: s("firstName").unwrap(),
        last_name: s("lastName"),
        role: s("role"),
        seniority: s("seniority"),
        linkedin: s("linkedin"),
        linkedin_source: s("linkedinSource"),
        linkedin_confidence: v["linkedinConfidence"].as_f64(),
        found_on: s("foundOn").unwrap(),
        source: s("source"),
        source_confidence: v["sourceConfidence"].as_f64(),
        department: s("department"),
        title_confidence: v["titleConfidence"].as_f64(),
        appointed_on: v.get("appointedOn").map(|a| a.as_str().map(str::to_string)),
        email: EmailFinding::from_json(&v["email"]),
        phone: s("phone"),
        phone_check: v.get("phoneCheck").cloned(),
        log: v["log"].as_array().unwrap().iter().map(StepLog::from_json).collect(),
        cost_credits: v["costCredits"].as_f64().unwrap(),
    }
}

fn outcome_of(v: &Value) -> CompanyEnrichment {
    let ce = &v["companyEmail"];
    let check = &ce["check"];
    CompanyEnrichment {
        facts: v.get("facts").filter(|f| !f.is_null()).cloned(),
        pattern: InferredPattern::from_json(&v["pattern"]),
        company_email: ce.is_object().then(|| {
            (
                ce["address"].as_str().unwrap().into(),
                EmailCheck {
                    email: check["email"].as_str().unwrap().into(),
                    status: check["status"].as_str().unwrap().into(),
                    reason: check["reason"].as_str().unwrap().into(),
                    syntax: check["checks"]["syntax"] == json!(true),
                    disposable: check["checks"]["disposable"] == json!(true),
                    role: check["checks"]["role"] == json!(true),
                    mx: check["checks"]["mx"].as_bool(),
                    mx_hosts: super::strs(&check["checks"]["mxHosts"]),
                },
            )
        }),
        people: v["people"].as_array().unwrap().iter().map(person_of).collect(),
        log: v["log"].as_array().unwrap().iter().map(StepLog::from_json).collect(),
        cost_credits: v["costCredits"].as_f64().unwrap(),
        searches: v["searches"].as_f64(),
        hiring: v.get("hiring").map(|h| Some(h.clone()).filter(|h| !h.is_null())),
        registry: v.get("registry").cloned(),
        website_not_found: v["websiteNotFound"] == json!(true),
        sources: v.get("sources").cloned(),
    }
}

#[test]
fn persist_matches_typescript() {
    let f = fixture("persist");
    check(&f, "planEnrichmentWrite", |i| {
        let existing: Vec<Value> = i["existing"].as_array().unwrap().clone();
        let w = plan_enrichment_write(&i["company"], &outcome_of(&i["outcome"]), &existing, &ScoreProfile::default(), i["at"].as_str().unwrap());
        let mut v = w.to_json();
        // The TypeScript's contacts carry `kind` and `consent` only on inserts; log rows name their contact key.
        v["score"]["reasons"] = v["companyPatch"]["score_reasons"].clone();
        v
    });
    check(&f, "enrichmentSentence", |i| json!(enrichment_sentence(i)));
    check(&f, "mergeFacts", |i| {
        let parts: Vec<&Value> = i.as_array().unwrap().iter().collect();
        merge_facts(&parts)
    });
    check(&f, "siteTopicText", |i| json!(site_topic_text(i)));
}
