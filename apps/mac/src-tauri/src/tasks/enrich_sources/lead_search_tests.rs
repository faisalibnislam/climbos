//! lead_search against a temporary cluster and a fake network: Nominatim, Overpass and the NPI registry answered by
//! FakeHttp, the answer kept for 7 days and served from the cache, an empty answer not kept, every source failing.

use serde_json::{json, Value};

use super::lead_osm::OsmUrls;
use super::lead_search::{run_lead_search, FindDeps, LEAD_SEARCH_TTL_MS, OVERTURE_TIMEOUT_MS, REGISTER_TIMEOUT_MS};
use crate::tasks::http::fake::FakeHttp;
use crate::tasks::http::{HttpError, HttpErrorKind, HttpRequest, HttpResponse};
use crate::tasks::request::testing::{queue, state};
use crate::tasks::testkit::{workspace, Kit};

fn deps() -> FindDeps {
    FindDeps { urls: OsmUrls::default(), overture: None, web: None, socrata_app_token: None, overture_max_boxes: 3, overture_timeout_ms: OVERTURE_TIMEOUT_MS, register_timeout_ms: REGISTER_TIMEOUT_MS }
}

fn ok(body: Value) -> Result<HttpResponse, HttpError> {
    Ok(HttpResponse { status: 200, headers: vec![], body: body.to_string().into_bytes() })
}

/// Austin, Texas: two dentists on the map (one also in the NPI registry, by phone and name) and one more in the registry.
fn fake_world(elements: Value) -> std::sync::Arc<FakeHttp> {
    FakeHttp::new(move |r: &HttpRequest| {
        let u = url::Url::parse(&r.url).unwrap();
        match u.host_str().unwrap_or("") {
            "nominatim.openstreetmap.org" => ok(json!([{
                "display_name": "Austin, Travis County, Texas, United States", "name": "Austin",
                "boundingbox": ["30.10", "30.45", "-97.90", "-97.55"],
                "address": { "country_code": "us", "city": "Austin", "ISO3166-2-lvl4": "US-TX" }, "osm_type": "relation", "osm_id": 113314
            }])),
            "overpass-api.de" | "maps.mail.ru" => ok(json!({ "elements": elements })),
            "npiregistry.cms.hhs.gov" => ok(json!({ "results": [
                { "number": "1234567890", "enumeration_type": "NPI-2", "basic": { "organization_name": "SMILE DENTAL OF AUSTIN PLLC", "status": "A", "enumeration_date": "2025-01-01" },
                  "addresses": [{ "address_purpose": "LOCATION", "address_1": "1 CONGRESS AVE", "city": "AUSTIN", "state": "TX", "postal_code": "78701", "country_code": "US", "telephone_number": "512-555-0100" }],
                  "taxonomies": [{ "desc": "Dentist, General Practice", "primary": true }] },
                { "number": "2234567890", "enumeration_type": "NPI-2", "basic": { "organization_name": "NEW TOOTH CO", "status": "A", "enumeration_date": "2026-11-01" },
                  "addresses": [{ "address_purpose": "LOCATION", "address_1": "9 LAMAR BLVD", "city": "AUSTIN", "state": "TX", "postal_code": "78704" }],
                  "taxonomies": [{ "desc": "Dentist", "primary": true }] }
            ] })),
            other => Err(HttpError { kind: HttpErrorKind::Failed, message: format!("unexpected host {other}") }),
        }
    })
}

#[test]
fn a_search_is_answered_by_the_map_and_registers_then_from_the_cache() {
    let Some(kit) = Kit::start() else { return };
    super::common::set_no_wait(true);
    tauri::async_runtime::block_on(async {
        let (ws, user) = workspace(&kit, "leadsearch").await;
        let elements = json!([
            { "type": "node", "id": 1, "lat": 30.27, "lon": -97.74, "tags": { "name": "Smile Dental", "amenity": "dentist", "phone": "+1 512 555 0100", "website": "https://smiledental.test" } },
            { "type": "node", "id": 2, "lat": 30.3, "lon": -97.7, "tags": { "name": "Bright Teeth", "healthcare": "dentist" } }
        ]);
        let http = fake_world(elements);
        let (id, payload) = queue(&kit, &ws, &user, "lead_search", json!({ "category": "dentist", "place": "Austin, TX" })).await;
        let (ctx, log) = kit.ctx("lead_search", http.clone(), &[]);
        run_lead_search(&ctx, &payload, Some(deps())).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["status"], "done", "{st}");
        let r = &st["result"];
        assert_eq!(r["cached"], json!(false));
        assert_eq!(r["sources"], json!(["openstreetmap", "npi"]));
        let names: Vec<&str> = r["companies"].as_array().unwrap().iter().map(|c| c["name"].as_str().unwrap()).collect();
        // The registry's "Smile Dental of Austin PLLC" is the map's Smile Dental (same phone, one name inside the other).
        assert_eq!(names, vec!["Smile Dental", "New Tooth Co", "Bright Teeth"], "{r}");
        // Its gaps filled from the register.
        assert_eq!(r["companies"][0]["address"], "1 Congress Ave, Austin, TX 78701");
        assert_eq!(r["companies"][0]["postcode"], "78701");
        assert_eq!(r["place"]["name"], "Austin, Travis County, Texas, United States");
        assert_eq!(r["attributions"].as_array().unwrap().len(), 2);
        assert!(r["attribution"].as_str().unwrap().starts_with("Data © OpenStreetMap contributors"));
        assert!(r["fetchedAt"].as_str().unwrap().ends_with('Z'));
        assert!(log.lock().unwrap().iter().any(|l| l.starts_with("info lead_search: lead search fetched")));
        let cache = kit.owner("select key, round(extract(epoch from expires_at - now()))::bigint as ttl from public.worker_cache where key like 'lead_search:%'", &[]).await;
        assert_eq!(cache[0]["key"], "lead_search:v6:dentist|austin, tx");
        let ttl = cache[0]["ttl"].as_i64().unwrap();
        assert!((LEAD_SEARCH_TTL_MS / 1000.0) as i64 - ttl <= 10, "{ttl}");
        let sent = http.requests().len();

        // The same search again (spelled differently): from the cache, nothing sent.
        let (id, payload) = queue(&kit, &ws, &user, "lead_search", json!({ "category": " Dentist", "place": "austin,  TX " })).await;
        run_lead_search(&ctx, &payload, Some(deps())).await.unwrap();
        let r = state(&kit, &id).await["result"].clone();
        assert_eq!(r["cached"], json!(true));
        assert_eq!(r["companies"].as_array().unwrap().len(), 3);
        assert_eq!(http.requests().len(), sent);

        // A kind nobody lists: nothing found, nothing kept.
        let empty = fake_world(json!([]));
        let (id, payload) = queue(&kit, &ws, &user, "lead_search", json!({ "category": "escape rooms", "place": "Austin, TX" })).await;
        let (ctx2, _) = kit.ctx("lead_search", empty.clone(), &[]);
        run_lead_search(&ctx2, &payload, Some(deps())).await.unwrap();
        let st = state(&kit, &id).await;
        assert_eq!(st["result"]["companies"], json!([]), "{st}");
        assert_eq!(kit.owner("select count(*)::int as n from public.worker_cache where key like 'lead_search:%escape%'", &[]).await[0]["n"], 0);

        // A missing field fails for good.
        let (id, payload) = queue(&kit, &ws, &user, "lead_search", json!({ "place": "Austin" })).await;
        run_lead_search(&ctx, &payload, Some(deps())).await.unwrap();
        assert_eq!(state(&kit, &id).await["error"], "category is required.");
    });
    super::common::set_no_wait(false);
}
