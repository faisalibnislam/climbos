//! Parity with the TypeScript (fixtures/intel-engine.json, written by apps/mac/src/engine/rust-task-parity.test.ts):
//! every function here gives the TypeScript's recorded answer for the same input.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};

use super::explain::{check_explanation, ExplainInput};
use super::fit::{buyer_fit_for_opportunities, profile_match_text, profile_targets, read_lookalike, score_stored_company, signal_relevance, standard_industry, Facts, LeadScore, Reason, Targets, TargetsInput};
use super::opps::{build_candidates, candidate_score, check_problems, keep_cited, parse_details, problem_key, Company, OppEvidence};
use super::scores::{clean_score_weights, score_company, Evidence, Settings};
use super::topics::{match_topic_rules, offer_relevance, pick_decision_maker, title_fits, ContactLite, EvidenceForOffer, Offer, Topic};
use super::words::{clean_bands, clean_profiles, clean_weights, intent_terms, learn_weights, profile_for, signal_freshness, term_matches, trend_of, weights_json, Term};
use super::{date_parse, jn, jn_opt, strings};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/intel-engine.json")).unwrap()
}

fn cases<'a>(f: &'a Value, name: &str) -> &'a Vec<Value> {
    f[name].as_array().unwrap_or_else(|| panic!("{name} missing"))
}

fn term_json(t: &Term) -> Value {
    json!({ "phrase": t.phrase, "words": t.words })
}

fn opt(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

fn now(i: &Value) -> f64 {
    date_parse(i["now"].as_str().unwrap()).unwrap()
}

fn targets_input(v: &Value) -> TargetsInput {
    TargetsInput {
        profile: v["profile"].clone(),
        offers: v["offers"].as_array().map(|a| a.iter().map(Offer::from_json).collect()).unwrap_or_default(),
        legacy: v["legacy"].as_object().map(|l| (l.get("offerings").and_then(Value::as_str).map(str::to_string), l.get("customers").and_then(Value::as_str).map(str::to_string), l.get("locations").and_then(Value::as_array).map(|_| strings(&l["locations"])))),
        lead: if v["lead"].is_null() { None } else { Some(v["lead"].clone()) },
        intent_keywords: strings(&v["intentKeywords"]),
        seo_competitors: strings(&v["seoCompetitors"]),
    }
}

fn topics_of(v: &Value) -> Vec<Topic> {
    v.as_array().unwrap().iter().map(Topic::from_json).collect()
}

fn targets_json(t: &Targets) -> Value {
    let s = &t.score;
    let mut score = json!({ "categories": s.categories, "locations": s.locations, "tech": s.tech, "minPeople": jn_opt(s.min_people), "maxPeople": jn_opt(s.max_people), "lookalike": s.lookalike });
    if !s.size_bands.is_empty() {
        score["sizeBands"] = json!(s.size_bands);
    }
    if !s.tech_lacks.is_empty() {
        score["techLacks"] = json!(s.tech_lacks);
    }
    score["exclusions"] = match &s.exclusions {
        None => Value::Null,
        Some(e) => json!({ "industries": e.industries.iter().map(|x| json!({ "raw": x.raw, "std": x.std })).collect::<Vec<_>>(), "companies": e.companies, "regions": e.regions, "sizes": e.sizes }),
    };
    json!({
        "places": t.places, "sizes": t.sizes, "buyerTitles": t.buyer_titles, "pains": t.pains, "keywords": t.keywords,
        "triggers": t.triggers.iter().map(|x| json!({ "kind": x.kind, "words": x.words })).collect::<Vec<_>>(),
        "competitors": t.competitors, "offers": t.offers.iter().map(Offer::to_json).collect::<Vec<_>>(),
        "terms": t.terms.iter().map(term_json).collect::<Vec<_>>(), "requireBuyerFit": t.require_buyer_fit, "score": score,
    })
}

fn by_id(topics: &[Topic]) -> HashMap<String, &Topic> {
    topics.iter().map(|t| (t.id.clone(), t)).collect()
}

/// Compares and names the first difference.
fn same(name: &str, input: &Value, got: Value, want: &Value) {
    assert_eq!(&got, want, "{name}({})", super::cut(&input.to_string(), 400));
}

#[test]
fn words_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "intentTerms") {
        let i = &c["in"];
        let got = intent_terms(&strings(&i["keywords"]), i["offerings"].as_str());
        same("intentTerms", i, json!(got.iter().map(term_json).collect::<Vec<_>>()), &c["out"]);
    }
    for c in cases(&f, "termMatches") {
        let i = &c["in"];
        let got: Vec<bool> = intent_terms(&strings(&i["keywords"]), None).iter().map(|t| term_matches(t, i["text"].as_str().unwrap())).collect();
        same("termMatches", i, json!(got), &c["out"]);
    }
    for c in cases(&f, "cleanWeights") {
        same("cleanWeights", &c["in"], weights_json(&clean_weights(&c["in"])), &c["out"]);
    }
    for c in cases(&f, "cleanProfiles") {
        let got: serde_json::Map<String, Value> = clean_profiles(&c["in"]).into_iter().map(|(k, v)| (k, json!(v.into_iter().map(jn).collect::<Vec<_>>()))).collect();
        same("cleanProfiles", &c["in"], Value::Object(got), &c["out"]);
    }
    for c in cases(&f, "cleanBands") {
        let b = clean_bands(&c["in"]);
        same("cleanBands", &c["in"], json!({ "very_high": jn(b.very_high), "high": jn(b.high), "medium": jn(b.medium), "low": jn(b.low) }), &c["out"]);
    }
    for c in cases(&f, "cleanScoreWeights") {
        let w = clean_score_weights(&c["in"]);
        same("cleanScoreWeights", &c["in"], json!({ "fit": jn(w[0]), "intent": jn(w[1]), "signal": jn(w[2]), "timing": jn(w[3]) }), &c["out"]);
    }
    for c in cases(&f, "signalFreshness") {
        let i = &c["in"];
        let got = signal_freshness(i["at"].as_str(), now(i), &profile_for(i["kind"].as_str().unwrap(), &clean_profiles(&i["profiles"])), i["freshUntil"].as_str());
        same("signalFreshness", i, jn(got), &c["out"]);
    }
    for c in cases(&f, "trendOf") {
        let i = &c["in"];
        let h: Vec<(String, Option<f64>)> = i["history"].as_array().unwrap().iter().map(|x| (x["day"].as_str().unwrap().to_string(), x["intent"].as_f64())).collect();
        same("trendOf", i, json!(trend_of(&h, i["current"].as_f64(), now(i))), &c["out"]);
    }
    for c in cases(&f, "learnWeights") {
        let i = &c["in"];
        let deals: Vec<(String, bool, String)> = i["deals"].as_array().unwrap().iter().map(|d| (d["companyId"].as_str().unwrap().into(), d["won"].as_bool().unwrap(), d["closedAt"].as_str().unwrap().into())).collect();
        let signals: Vec<(String, String, String)> = i["signals"].as_array().unwrap().iter().map(|s| (s["companyId"].as_str().unwrap().into(), s["kind"].as_str().unwrap().into(), s["at"].as_str().unwrap().into())).collect();
        let got = match learn_weights(&deals, &signals, now(i)) {
            Ok(l) => json!({ "ok": true, "learned": l }),
            Err((reason, deals)) => json!({ "ok": false, "reason": reason, "deals": deals }),
        };
        same("learnWeights", i, got, &c["out"]);
    }
}

#[test]
fn topics_titles_and_offers_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "matchTopicRules") {
        let i = &c["in"];
        let topics = topics_of(&i["topics"]);
        let got: Vec<Value> = i["signals"].as_array().unwrap().iter().map(|s| match_topic_rules(s["text"].as_str().unwrap(), &topics, s["kind"].as_str().unwrap()).map(|m| m.to_json()).unwrap_or(Value::Null)).collect();
        for (k, (g, w)) in got.iter().zip(c["out"].as_array().unwrap()).enumerate() {
            assert_eq!(g, w, "matchTopicRules({})", i["signals"][k]);
        }
    }
    for c in cases(&f, "titleFits") {
        let i = &c["in"];
        let got: Vec<bool> = i["pairs"].as_array().unwrap().iter().map(|p| title_fits(p[0].as_str().unwrap(), p[1].as_str().unwrap())).collect();
        same("titleFits", i, json!(got), &c["out"]);
    }
    for c in cases(&f, "offerRelevance") {
        let i = &c["in"];
        let topics = topics_of(&i["topics"]);
        let ids = by_id(&topics);
        let offers: Vec<Offer> = i["offers"].as_array().unwrap().iter().map(Offer::from_json).collect();
        let got: Vec<Vec<Value>> = i["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                offers
                    .iter()
                    .map(|o| {
                        let (v, why) = offer_relevance(o, &EvidenceForOffer { kind: e["kind"].as_str().unwrap(), text: e["text"].as_str().unwrap(), topic_id: e["topicId"].as_str() }, &ids);
                        json!({ "value": jn(v), "why": why })
                    })
                    .collect()
            })
            .collect();
        same("offerRelevance", &json!(null), json!(got), &c["out"]);
    }
    for c in cases(&f, "pickDecisionMaker") {
        let i = &c["in"];
        let contacts: Vec<ContactLite> = i["contacts"].as_array().unwrap().iter().map(ContactLite::from_json).collect();
        let offer = (!i["offer"].is_null()).then(|| Offer::from_json(&i["offer"]));
        same("pickDecisionMaker", i, pick_decision_maker(&contacts, offer.as_ref()).map(|d| d.to_json()).unwrap_or(Value::Null), &c["out"]);
    }
    for c in cases(&f, "standardIndustry") {
        let got: Vec<Value> = c["in"].as_array().unwrap().iter().map(|x| standard_industry(x.as_str()).map(|i| json!(i.name)).unwrap_or(Value::Null)).collect();
        same("standardIndustry", &c["in"], json!(got), &c["out"]);
    }
}

#[test]
fn fit_and_profile_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "profileTargets") {
        same("profileTargets", &c["in"], targets_json(&profile_targets(&targets_input(&c["in"]))), &c["out"]);
    }
    for c in cases(&f, "scoreStoredCompany") {
        let i = &c["in"];
        let profile = profile_targets(&targets_input(&i["targets"])).score;
        for (k, co) in i["companies"].as_array().unwrap().iter().enumerate() {
            let got = score_stored_company(co, read_lookalike(&co["lookalike_row"]), &profile).to_json();
            assert_eq!(got, c["out"][k], "scoreStoredCompany({co})");
        }
    }
    for c in cases(&f, "signalRelevance") {
        let i = &c["in"];
        let t = profile_targets(&targets_input(&i["targets"]));
        let topics = topics_of(&i["topics"]);
        let ids = by_id(&topics);
        for (k, s) in i["signals"].as_array().unwrap().iter().enumerate() {
            let (_, got) = signal_relevance(&t, s["kind"].as_str().unwrap(), s["text"].as_str().unwrap(), s["topicId"].as_str(), &ids);
            assert_eq!(got, c["out"][k], "signalRelevance({s})");
        }
    }
    for c in cases(&f, "buyerFit") {
        let i = &c["in"];
        let t = profile_targets(&targets_input(&i["targets"]));
        let got: Vec<Value> = i["companies"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                let facts = Facts { city: opt(&x["city"]), country: opt(&x["country"]), address: opt(&x["address"]), region: opt(&x["region"]), employees: x.get("employees").cloned().unwrap_or(Value::Null), ..Default::default() };
                let (ok, why) = buyer_fit_for_opportunities(&t, &facts);
                json!({ "ok": ok, "why": why })
            })
            .collect();
        same("buyerFit", i, json!(got), &c["out"]);
    }
    for c in cases(&f, "profileMatchText") {
        same("profileMatchText", &c["in"], json!(profile_match_text(&c["in"])), &c["out"]);
    }
}

fn lead_score(v: &Value) -> Option<LeadScore> {
    let o = v.as_object()?;
    Some(LeadScore {
        score: o["score"].as_f64().unwrap(),
        reasons: o["reasons"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| Reason {
                factor: match r["factor"].as_str().unwrap() {
                    "category" => "category",
                    "email" => "email",
                    "phone" => "phone",
                    "website" => "website",
                    "size" => "size",
                    _ => "location",
                },
                points: r["points"].as_f64().unwrap(),
                max: r["max"].as_f64().unwrap(),
                text: r["text"].as_str().unwrap().into(),
                missing: r["missing"] == json!(true),
            })
            .collect(),
        excluded: None,
    })
}

#[test]
fn scores_and_opportunities_match_the_typescript() {
    let f = fixture();
    for c in cases(&f, "scoreCompany") {
        let i = &c["in"];
        let s = &i["settings"];
        let settings = Settings { weights: clean_score_weights(&s["score_weights"]), profiles: clean_profiles(&s["decay_profiles"]), bands: clean_bands(&s["bands"]), manual: clean_weights(&s["weights"]), learned: clean_weights(&s["learned"]["weights"]) };
        let evidence: Vec<Evidence> = i["evidence"].as_array().unwrap().iter().map(Evidence::from_json).collect();
        let history: Vec<(String, Option<f64>, Option<f64>)> = i["history"].as_array().unwrap().iter().map(|h| (h["day"].as_str().unwrap().into(), h["intent"].as_f64(), h["signal"].as_f64())).collect();
        let fit = lead_score(&i["fit"]);
        let got = score_company(fit.as_ref(), &evidence, &history, i["hasOffers"].as_bool().unwrap(), &settings, now(i)).to_json();
        for k in ["fit", "intent", "signal", "timing", "opportunity", "band", "trend", "confidence", "topicIds", "evidenceAt"] {
            assert_eq!(got[k], c["out"][k], "scoreCompany {k}");
        }
        for k in ["fit", "intent", "signal", "timing", "opportunity"] {
            assert_eq!(got["explanation"][k], c["out"]["explanation"][k], "scoreCompany explanation.{k}");
        }
    }
    for c in cases(&f, "buildCandidates") {
        let i = &c["in"];
        let topics = topics_of(&i["topics"]);
        let ids = by_id(&topics);
        let co = &i["company"];
        let company = Company { name: co["name"].as_str().unwrap().into(), category: opt(&co["category"]), city: opt(&co["city"]), industry_text: co["industryText"].as_str().unwrap().into() };
        let evidence: Vec<OppEvidence> = i["evidence"].as_array().unwrap().iter().map(OppEvidence::from_json).collect();
        let offers: Vec<Offer> = i["offers"].as_array().unwrap().iter().map(Offer::from_json).collect();
        let contacts: Vec<ContactLite> = i["contacts"].as_array().unwrap().iter().map(ContactLite::from_json).collect();
        let got: Vec<Value> = build_candidates(&company, &evidence, &offers, &ids, &contacts, now(i)).iter().map(|k| k.to_json()).collect();
        same("buildCandidates", &json!(null), json!(got), &c["out"]);
    }
    for c in cases(&f, "candidateScore") {
        let i = &c["in"];
        same("candidateScore", i, jn_opt(candidate_score(i[0].as_f64(), i[1].as_f64().unwrap())), &c["out"]);
    }
    for c in cases(&f, "problemKey") {
        let i = &c["in"];
        same("problemKey", i, json!(problem_key(i[0].as_str(), i[1].as_str().unwrap())), &c["out"]);
    }
    for c in cases(&f, "keepCited") {
        let i = &c["in"];
        let known: HashSet<String> = strings(&i["known"]).into_iter().collect();
        let (kept, dropped) = keep_cited(i["statements"].as_array().unwrap(), &known);
        same("keepCited", i, json!({ "kept": kept, "dropped": dropped }), &c["out"]);
    }
    for c in cases(&f, "parseDetails") {
        same("parseDetails", &c["in"], parse_details(&c["in"]).unwrap_or(Value::Null), &c["out"]);
    }
    for c in cases(&f, "checkProblems") {
        let i = &c["in"];
        let ev: Vec<(String, String, String)> = i["input"]["evidence"].as_array().unwrap().iter().map(|e| (e["id"].as_str().unwrap().into(), e["text"].as_str().unwrap().into(), e["date"].as_str().unwrap().into())).collect();
        let got = check_problems(&i["answer"], &ev, &strings(&i["input"]["offers"]))
            .map(|ps| json!(ps.iter().map(|p| json!({ "problem": p.problem, "offer": p.offer, "evidenceIds": p.evidence_ids })).collect::<Vec<_>>()))
            .unwrap_or(Value::Null);
        same("checkProblems", i, got, &c["out"]);
    }
    for c in cases(&f, "checkExplanation") {
        let i = &c["in"];
        let inp = &i["input"];
        let input = ExplainInput { company: inp["company"].clone(), problem: inp["problem"].as_str().unwrap().into(), offer: inp["offer"].clone(), decision_maker: inp["decisionMaker"].clone(), evidence: inp["evidence"].as_array().unwrap().clone() };
        let got = match check_explanation(&i["raw"], &input) {
            Ok(d) => json!({ "ok": true, "details": d, "dropped": d["dropped"] }),
            Err(r) => json!({ "ok": false, "reasons": [r] }),
        };
        same("checkExplanation", &json!(null), got, &c["out"]);
    }
}
