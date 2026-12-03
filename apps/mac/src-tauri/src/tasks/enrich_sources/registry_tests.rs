//! Parity with the TypeScript for the registries (fixtures/enrich-registry.json).

use serde_json::{json, Value};

use super::parity_tests::same;
use super::registry::*;
use crate::tasks::intel::jn;

fn cand_from(v: &Value) -> Candidate {
    Candidate {
        id: v["id"].as_str().unwrap_or("").into(),
        name: v["name"].as_str().unwrap_or("").into(),
        other_names: super::common::strings(&v["otherNames"]),
        website: v["website"].as_str().map(str::to_string),
        postcode: v["postcode"].as_str().map(str::to_string),
        city: v["city"].as_str().map(str::to_string),
        active: v["active"].as_bool(),
        raw: Value::Null,
    }
}

fn cand_json(c: &Candidate, website: bool) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("id".into(), json!(c.id));
    m.insert("name".into(), json!(c.name));
    m.insert("otherNames".into(), json!(c.other_names));
    if website {
        m.insert("website".into(), json!(c.website));
    }
    m.insert("postcode".into(), json!(c.postcode));
    m.insert("city".into(), json!(c.city));
    m.insert("active".into(), json!(c.active));
    Value::Object(m)
}

fn mc(v: &Value) -> MatchCompany {
    let s = |k: &str| v[k].as_str().map(str::to_string);
    MatchCompany { name: s("name"), domain: s("domain"), website: s("website"), postcode: s("postcode"), city: s("city") }
}

fn run(name: &str, i: &Value) -> Value {
    let s = |v: &Value| v.as_str().map(str::to_string);
    match name {
        "employeeRange" => {
            let (label, min, max) = employee_range(i.as_f64().unwrap());
            json!({ "label": label, "min": jn(min), "max": max.map(jn) })
        }
        "mergeFacts" => {
            let parts: Vec<&Value> = i.as_array().unwrap().iter().collect();
            merge_facts(&parts)
        }
        "nameSimilarity" => jn(name_similarity(i[0].as_str().unwrap(), i[1].as_str().unwrap())),
        "pickRegisterMatch" => {
            let cands: Vec<Candidate> = i["candidates"].as_array().unwrap().iter().map(cand_from).collect();
            pick_register_match(&mc(&i["company"]), &cands).map(|(c, conf, basis)| json!({ "id": c.id, "confidence": conf, "basis": basis })).unwrap_or(Value::Null)
        }
        "registerCountry" => json!(register_country(i["c"]["country"].as_str(), i["c"]["domain"].as_str(), i["hint"].as_str())),
        "countryCode" => json!(country_code(i.as_str())),
        "gleifCountry" => json!(gleif_country(i["c"]["country"].as_str(), i["c"]["domain"].as_str(), i["hint"].as_str())),
        "websiteVariants" => json!(website_variants(i.as_str().unwrap())),
        "wikidataQuery" => json!(wikidata_query(i.as_str().unwrap())),
        "parseWikidata" => parse_wikidata(&i["body"], i["name"].as_str(), i["at"].as_str().unwrap()),
        "isUkCompany" => json!(is_uk_company(i["country"].as_str(), i["postcode"].as_str(), i["domain"].as_str())),
        "pickCompaniesHouseMatch" => pick_companies_house_match(i["company"]["name"].as_str().unwrap(), i["company"]["domain"].as_str(), i["company"]["postcode"].as_str(), i["items"].as_array().unwrap()),
        "sicDescription" => json!(sic_description(i.as_str().unwrap())),
        "officerDisplayName" => json!(officer_display_name(i.as_str().unwrap())),
        "parseDirectors" => json!(parse_directors(&i["body"], i["number"].as_str().unwrap(), i["max"].as_u64().unwrap() as usize)),
        "parseCompaniesHouseProfile" => parse_companies_house_profile(&i["body"], i["at"].as_str().unwrap(), i["confidence"].as_f64().unwrap()),
        "parseTickers" => json!(parse_tickers(i)),
        "matchTicker" => match_ticker(i["name"].as_str().unwrap(), i["tickers"].as_array().unwrap()),
        "parseSubmissions" => parse_submissions(&i["body"], i["domain"].as_str(), i["at"].as_str().unwrap()),
        "pickGleifMatch" => pick_gleif_match(i["company"]["name"].as_str().unwrap(), i["company"]["city"].as_str(), i["country"].as_str().unwrap(), i["records"].as_array().unwrap()),
        "formatGleifAddress" => json!(format_gleif_address(i)),
        "parseGleifRecord" => {
            let p = |v: &Value| v.is_object().then(|| (s(&v["lei"]).unwrap(), s(&v["name"]).unwrap()));
            parse_gleif_record(&i["match"], i["at"].as_str().unwrap(), (p(&i["parents"]["direct"]), p(&i["parents"]["ultimate"])), i["legalFormName"].as_str())
        }
        "gleifSearchPath" => json!(gleif_search_path(i["name"].as_str().unwrap(), i["country"].as_str().unwrap())),
        "brregCandidates" => json!(brreg_candidates(i).iter().map(|c| cand_json(c, true)).collect::<Vec<_>>()),
        "parseBrregUnit" => parse_brreg_unit(&i["u"], i["at"].as_str().unwrap(), i["confidence"].as_f64().unwrap()),
        "rechercheCandidates" => json!(recherche_candidates(i).iter().map(|c| cand_json(c, false)).collect::<Vec<_>>()),
        "parseRecherche" => parse_recherche(&i["r"], i["at"].as_str().unwrap(), i["confidence"].as_f64().unwrap()),
        "prhCandidates" => json!(prh_candidates(i).iter().map(|c| cand_json(c, true)).collect::<Vec<_>>()),
        "parsePrh" => parse_prh(&i["c"], i["at"].as_str().unwrap(), i["confidence"].as_f64().unwrap()),
        "abrCandidates" => json!(abr_candidates(i)
            .iter()
            .map(|c| {
                let mut m = serde_json::Map::new();
                m.insert("id".into(), json!(c.id));
                m.insert("abn".into(), json!(c.id));
                m.insert("name".into(), json!(c.name));
                if !c.other_names.is_empty() {
                    m.insert("otherNames".into(), json!(c.other_names));
                }
                m.insert("postcode".into(), json!(c.postcode));
                m.insert("city".into(), Value::Null);
                m.insert("active".into(), json!(c.active));
                Value::Object(m)
            })
            .collect::<Vec<_>>()),
        "parseAbrDetails" => parse_abr_details(&i["d"], i["at"].as_str().unwrap(), i["confidence"].as_f64().unwrap()),
        other => panic!("no Rust function for {other}"),
    }
}

#[test]
fn every_registry_function_matches_typescript() {
    let f: Value = serde_json::from_str(include_str!("../fixtures/enrich-registry.json")).unwrap();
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
