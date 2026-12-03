//! Parity with the TypeScript for Find's sources (fixtures/lead-search.json, written by
//! apps/mac/src/engine/rust-task-parity.test.ts): each function gives the recorded answer for the same input.

use serde_json::{json, Value};

use super::lead_merge::*;
use super::lead_osm::*;
use super::lead_overture::*;
use super::lead_registers::*;
use super::lead_search::{centre_of, lead_search_cache_key};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../fixtures/lead-search.json")).unwrap()
}

thread_local! {
    static FAILS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn each(f: &Value, name: &str, run: impl Fn(&Value) -> Value) {
    let cases = f[name].as_array().unwrap_or_else(|| panic!("{name} missing"));
    assert!(!cases.is_empty(), "{name} has no cases");
    for c in cases {
        let got = run(&c["in"]);
        if got != c["out"] {
            FAILS.with(|v| v.borrow_mut().push(format!("{name}({})\n  got:  {got}\n  want: {}", c["in"], c["out"])));
        }
    }
}

fn bbox(v: &Value) -> Bbox {
    let a = v.as_array().unwrap();
    [a[0].as_f64().unwrap(), a[1].as_f64().unwrap(), a[2].as_f64().unwrap(), a[3].as_f64().unwrap()]
}

fn boxes(v: &Value) -> Vec<Bbox> {
    v.as_array().unwrap().iter().map(bbox).collect()
}

fn s(v: &Value) -> Option<&str> {
    v.as_str()
}

fn err<T: Into<Value>>(r: Result<T, String>) -> Value {
    match r {
        Ok(v) => v.into(),
        Err(e) => json!({ "error": e }),
    }
}

#[test]
fn find_sources_match_typescript() {
    let f = fixture();
    each(&f, "categoryKey", |i| json!(category_key(s(i).unwrap())));
    each(&f, "tagsForCategory", |i| json!(tags_for_category(s(i).unwrap()).map(|t| t.into_iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>())));
    each(&f, "isOnlineOnlyCategory", |i| json!(is_online_only_category(s(i).unwrap())));
    each(&f, "buildOverpassQuery", |i| json!(build_overpass_query(s(&i["category"]).unwrap(), &boxes(&i["boxes"]), i["limit"].as_u64().unwrap() as usize)));
    each(&f, "resolveSearchArea", |i| {
        let first = (!i["first"].is_null()).then_some(&i["first"]);
        err(area_from_answers(s(&i["category"]).unwrap(), s(&i["place"]).unwrap(), first, i["cities"].as_array().unwrap()).map(|a| a.to_json()))
    });
    each(&f, "searchOpenStreetMap", |i| {
        let area = SearchArea::from_json(&i["area"]);
        json!(companies_from_elements(i["elements"].as_array().unwrap(), &area, i["limit"].as_u64().unwrap() as usize))
    });
    each(&f, "boxIndex", |i| json!(box_index(&boxes(&i["boxes"]), i["lat"].as_f64(), i["lon"].as_f64())));
    each(&f, "centreOf", |i| bbox_json(&centre_of(bbox(&i["box"]), i["span"].as_f64().unwrap())));
    each(&f, "leadSearchCacheKey", |i| json!(lead_search_cache_key(s(&i["category"]).unwrap(), s(&i["place"]).unwrap())));
    each(&f, "mergeCompanies", |i| {
        let lists: Vec<Vec<Value>> = i["lists"].as_array().unwrap().iter().map(|l| l.as_array().unwrap().clone()).collect();
        let areas: Option<Vec<String>> = i["areas"].as_array().map(|a| a.iter().map(|x| x.as_str().unwrap().to_string()).collect());
        json!(merge_companies(&lists, &boxes(&i["boxes"]), i["limit"].as_u64().unwrap() as usize, areas.as_deref()))
    });
    each(&f, "normaliseName", |i| json!(normalise_name(s(i).unwrap())));
    each(&f, "sameBusiness", |i| json!(same_business(&i[0], &i[1])));
    each(&f, "phoneKey", |i| json!(phone_key(s(i))));
    each(&f, "streetKey", |i| json!(street_key(s(i))));
    each(&f, "flagProspects", |i| json!(flag_prospects(i.as_array().unwrap())));
    each(&f, "flagFromOsmTags", |i| json!(flag_from_osm_tags(i["tags"].as_object().unwrap(), s(&i["name"]).unwrap(), s(&i["domain"]))));
    each(&f, "flagFromOverture", |i| {
        let r = &i["row"];
        json!(flag_from_overture(s(&r["brand"]), s(&r["brand_wikidata"]), s(&r["category"]), s(&i["name"]).unwrap(), s(&i["domain"])))
    });
    each(&f, "publicRecords", |i| json!({ "tidyName": tidy_name(s(i).unwrap()), "entityLike": entity_like(s(i).unwrap()) }));
    each(&f, "businessName", |i| json!(business_name(s(&i[0]), s(&i[1]))));
    each(&f, "usPhone", |i| json!(us_phone(s(i))));
    each(&f, "zip5", |i| json!(zip5(s(i))));
    each(&f, "residentialAddress", |i| json!(residential_address(s(i))));
    each(&f, "usLocalities", |i| json!(us_localities(&SearchArea::from_json(i)).into_iter().map(|l| json!({ "name": l.name, "city": l.city, "state": l.state })).collect::<Vec<_>>()));
    each(&f, "npiKindFor", |i| json!(npi_kind_for(s(i).unwrap()).map(|k| k.1)));
    each(&f, "npiApplies", |i| json!(npi_applies(s(&i["category"]).unwrap(), &SearchArea::from_json(&i["area"]))));
    each(&f, "buildNpiRequests", |i| {
        let r = build_npi_requests(s(&i["category"]).unwrap(), &SearchArea::from_json(&i["area"]), i["max"].as_u64().unwrap() as usize);
        json!(r.into_iter().map(|(url, c, term)| json!({ "url": url, "city": { "name": c.name, "city": c.city, "state": c.state }, "term": term })).collect::<Vec<_>>())
    });
    each(&f, "parseNpiResponse", |i| err(parse_npi_response(s(&i["body"]).unwrap(), npi_kind_for(s(&i["category"]).unwrap()).map(|k| k.2)).map(Value::from)));
    each(&f, "licenceKindKey", |i| json!(licence_kind_key(s(i).unwrap())));
    each(&f, "licenceMatchFor", |i| match_json(&licence_match_for(licence_city(s(&i["city"]).unwrap()).unwrap(), s(&i["category"]).unwrap())));
    each(&f, "licenceTargets", |i| json!(licence_targets(s(&i["category"]).unwrap(), &SearchArea::from_json(&i["area"]), licence_cities()).into_iter().map(|c| c.id.clone()).collect::<Vec<_>>()));
    each(&f, "buildLicenceQuery", |i| {
        let q = build_licence_query(licence_city(s(&i["city"]).unwrap()).unwrap(), s(&i["category"]).unwrap(), i["limit"].as_u64().unwrap() as usize, s(&i["today"]).unwrap(), s(&i["token"]));
        match q {
            None => Value::Null,
            Some((url, None)) => json!({ "url": url }),
            Some((url, Some((k, v)))) => json!({ "url": url, "headers": { k: v } }),
        }
    });
    each(&f, "parseLicenceResponse", |i| err(parse_licence_response(licence_city(s(&i["city"]).unwrap()).unwrap(), s(&i["body"]).unwrap(), s(&i["category"]).unwrap()).map(Value::from)));
    each(&f, "overtureMatchFor", |i| overture_match_for(s(i).unwrap()).to_json());
    each(&f, "filesForBox", |i| {
        let files: Vec<OvertureFile> = i["files"].as_array().unwrap().iter().map(|x| OvertureFile { url: x["url"].as_str().unwrap().into(), bbox: bbox(&x["bbox"]) }).collect();
        json!(files_for_box(&files, bbox(&i["box"])))
    });
    each(&f, "buildOvertureQuery", |i| {
        let files: Vec<String> = i["files"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
        let m = match i["match"].get("categories") {
            Some(c) => OvertureMatch::Categories(c.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect()),
            None => OvertureMatch::Word(i["match"]["word"].as_str().unwrap().into()),
        };
        err(build_overture_query(&files, bbox(&i["box"]), &m, i["limit"].as_f64().unwrap()).map(Value::from))
    });
    each(&f, "overtureRowToCompany", |i| json!(overture_row_to_company(i)));
    let fails = FAILS.with(|v| v.borrow().clone());
    assert!(fails.is_empty(), "{} mismatches:\n{}", fails.len(), fails.join("\n"));
}
