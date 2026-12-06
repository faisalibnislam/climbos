//! search.test.ts, the search parts of directory.test.ts and job-start-geo.test.ts: through the app's router on a
//! temporary cluster, with people written by the test kit's stand-in import.

use serde_json::{json, Value};

use super::super::rpc_testkit::{caller, env, person, Env, EDITOR, OWNER, STRANGER, VIEWER};
use super::*;

#[allow(clippy::too_many_arguments)]
fn p(email: &str, name: &str, title: &str, company: &str, domain: Option<&str>, city: &str, state: Option<&str>, country: &str, extra: Value) -> Value {
    let mut more = json!({ "full_name": name, "title": title, "company_name": company, "city": city, "country": country, "extra": extra.to_string() });
    if let Some(d) = domain {
        more["company_domain"] = json!(d);
        more["website"] = json!(d);
    }
    if let Some(s) = state {
        more["state"] = json!(s);
    }
    person(email, more)
}

fn co(industry: &str, employees: &str, revenue: &str, tech: &str) -> Value {
    let mut o = serde_json::Map::new();
    for (k, v) in [("Industry", industry), ("Employees", employees), ("Revenue", revenue), ("Technologies", tech)] {
        if !v.is_empty() {
            o.insert(k.into(), json!(v));
        }
    }
    Value::Object(o)
}

/// search.test.ts's people, already normalised as the import writes them.
fn rows() -> Vec<Value> {
    let alpha = co("Software", "51-200", "$12M", "react, aws");
    let beta = co("Retail", "11-50", "800000", "shopify");
    let delta = co("Finance", "5000", "1.5B", "salesforce");
    let eps = co("Retail", "201-500", "40M", "");
    let mut amy = p("amy@alpha.io", "Amy Ash", "Chief Executive Officer", "Alpha", Some("alpha.io"), "Austin", Some("TX"), "US", alpha.clone());
    amy["phone"] = json!("+15125550001");
    amy["linkedin_url"] = json!("https://www.linkedin.com/in/amy-ash");
    vec![
        amy,
        p("ben@alpha.io", "Ben Birch", "Vice President Sales", "Alpha", Some("alpha.io"), "Austin", Some("TX"), "US", alpha.clone()),
        p("cal@alpha.io", "Cal Cedar", "Software Engineer", "Alpha", Some("alpha.io"), "Austin", Some("TX"), "US", alpha),
        p("dee@beta.co", "Dee Dale", "Head of Marketing", "Beta", Some("beta.co"), "Denver", Some("CO"), "US", beta.clone()),
        p("eve@beta.co", "Eve Elm", "Marketing Manager", "Beta", Some("beta.co"), "Denver", Some("CO"), "US", beta),
        p("fay@gamma.ca", "Fay Fir", "Founder", "Gamma", Some("gamma.ca"), "Toronto", Some("ON"), "CA", co("Software", "1-10", "", "")),
        p("gus@gmail.com", "Gus Gum", "Plumber", "Gus Plumbing", None, "Toronto", Some("ON"), "CA", json!({})),
        p("hal@delta.com.au", "Hal Hazel", "Account Executive", "Delta", Some("delta.com.au"), "Sydney", Some("NSW"), "AU", delta.clone()),
        p("ivy@delta.com.au", "Ivy Ivy", "Senior Accountant", "Delta", Some("delta.com.au"), "Sydney", Some("NSW"), "AU", delta),
        p("jon@epsilon.com", "Jon Juniper", "Sales Intern", "Epsilon", Some("epsilon.com"), "Austin", Some("TX"), "US", eps.clone()),
        p("kit@epsilon.com", "Kit Kale", "Chief Financial Officer", "Epsilon", Some("epsilon.com"), "Austin", Some("TX"), "US", eps),
        p("uma@london.co.uk", "Uma UK", "Chief Executive Officer", "London Ltd", Some("london.co.uk"), "London", None, "GB", co("Software", "11-50", "", "")),
    ]
}

fn setup(name: &str) -> Option<(Env, std::sync::MutexGuard<'static, ()>)> {
    let (e, g) = env(name)?;
    e.import("Search set", &rows());
    e.pg("insert into public.outreach_platform_suppressions (value, reason, source) values ('jon@epsilon.com', 'test', 'admin')", &[]);
    Some((e, g))
}

fn search(e: &Env, body: Value) -> Value {
    let mut b = body;
    b["ws"] = json!(e.ws);
    e.ok("climbos_directory_search", b)
}

fn names(r: &Value) -> Vec<String> {
    let mut n: Vec<String> = r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap().to_string()).collect();
    n.sort();
    n
}

fn find<'a>(r: &'a Value, name: &str) -> &'a Value {
    r["people"].as_array().unwrap().iter().find(|p| p["full_name"] == name).unwrap()
}

/// The same search scanning the words instead of the keyword index (search.test.ts set manifest.text to null).
fn scanned(e: &Env, b: &Value) -> (i64, Vec<String>) {
    let f = compile_filters(b, false, today_days());
    let base = search_base(&e.dir, &f.words, f.needs_company, false, false);
    let wh: String = f.conds.iter().map(|x| format!(" and ({})", x.sql)).collect();
    let all = e.q(&format!("select full_name, email from {base} where true{wh}"));
    let total = all.len() as i64;
    let mut n: Vec<String> = all.iter().filter(|r| r["email"] != "jon@epsilon.com").map(|r| r["full_name"].as_str().unwrap().to_string()).collect();
    n.sort();
    (total, n)
}

#[test]
fn searches_filters_facets_sorts_and_pages() {
    let Some((e, _g)) = setup("search") else { return };
    // Shows only visible people, in full, with company facts and derived seniority and department.
    let r = search(&e, json!({ "limit": 100 }));
    let n = names(&r);
    assert!(!n.contains(&"Uma UK".to_string()), "Uma (GB) is region-blocked");
    assert!(!n.contains(&"Jon Juniper".to_string()), "Jon is suppressed");
    assert_eq!(n.len(), 10);
    assert_eq!(r["totalIsEstimate"], json!(true));
    assert_eq!(r["facetsAreEstimates"], json!(false));
    assert!(r["tookMs"].is_u64());
    let amy = find(&r, "Amy Ash");
    for (k, v) in [
        ("seniority", json!("c_suite")),
        ("department", json!("executive")),
        ("email", json!("amy@alpha.io")),
        ("email_masked", json!("a•••@alpha.io")),
        ("phone", json!("+15125550001")),
        ("phone_display", json!("+1 512 555 0001")),
        ("has_phone", json!(true)),
        ("email_class", json!("work")),
        ("linkedin_url", json!("https://www.linkedin.com/in/amy-ash")),
        ("in_workspace", json!(false)),
        ("contact_id", Value::Null),
    ] {
        assert_eq!(amy[k], v, "{k}");
    }
    assert_eq!((amy["company"]["name"].clone(), amy["company"]["industry"].clone()), (json!("Alpha"), json!("Software Development")));
    assert_eq!((amy["company"]["employees"].as_f64(), amy["company"]["revenue"].as_f64()), (Some(101.0), Some(12_000_000.0)));
    assert_eq!(find(&r, "Gus Gum")["email_class"], json!("sole_trader"));
    let ben = find(&r, "Ben Birch");
    assert_eq!((ben["phone"].clone(), ben["phone_display"].clone(), ben["has_phone"].clone(), ben["linkedin_url"].clone()), (Value::Null, Value::Null, json!(false), Value::Null));
    for p in r["people"].as_array().unwrap() {
        assert!(p["email"].as_str().unwrap().contains('@') && !p["email"].as_str().unwrap().contains('•'));
        assert_eq!(p["has_phone"], json!(!p["phone"].is_null()));
    }
    let all = r.to_string();
    for hidden in ["jon@epsilon.com", "uma@london.co.uk"] {
        assert!(!all.contains(hidden));
    }
    assert_eq!(search(&e, json!({ "keywords": "jon" }))["people"], json!([]));
    assert_eq!(search(&e, json!({ "keywords": "uma" }))["people"], json!([]));

    // The page's phone numbers in one small query.
    let ids: Vec<i64> = r["people"].as_array().unwrap().iter().map(|p| p["id"].as_i64().unwrap()).collect();
    let page_ids: Vec<i64> = (0..50).map(|i| ids[i % ids.len()] + if i >= ids.len() { 1_000_000 } else { 0 }).collect();
    let c = e.dir.model.connect().unwrap();
    let got = page_phones(&c, &e.dir, &page_ids).unwrap();
    assert_eq!(got.values().cloned().collect::<Vec<_>>(), vec!["+15125550001".to_string()]);
    drop(c);

    // Include means any of, exclude means none of; ranges and bands narrow by company.
    let s = |b: Value| names(&search(&e, b));
    let v = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert_eq!(s(json!({ "person": { "titles": { "include": ["chief", "vp"] } } })), v(&["Amy Ash", "Ben Birch", "Kit Kale"]));
    assert_eq!(s(json!({ "person": { "titles": { "include": ["chief", "vp"], "exclude": ["financial"] } } })), v(&["Amy Ash", "Ben Birch"]));
    assert_eq!(s(json!({ "person": { "titleValues": ["chief executive officer", "VP Sales", "Chief"] } })), v(&["Amy Ash", "Ben Birch"]));
    assert_eq!(s(json!({ "person": { "seniority": ["founder"] } })), v(&["Fay Fir"]));
    assert_eq!(s(json!({ "person": { "seniority": ["head", "vp"] } })), v(&["Ben Birch", "Dee Dale"]));
    assert_eq!(s(json!({ "person": { "department": ["marketing"] } })), v(&["Dee Dale", "Eve Elm"]));
    assert_eq!(s(json!({ "person": { "countries": ["ca"] } })), v(&["Fay Fir", "Gus Gum"]));
    assert_eq!(s(json!({ "person": { "states": ["US:CO"] } })), v(&["Dee Dale", "Eve Elm"]));
    assert_eq!(s(json!({ "person": { "cities": ["AU:NSW:Sydney", "Denver"] } })), v(&["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]));
    assert_eq!(s(json!({ "person": { "hasPhone": true } })), v(&["Amy Ash"]));
    // Can reach: each way ticked must be there (all of them, not any).
    assert_eq!(s(json!({ "person": { "hasLinkedin": true } })), v(&["Amy Ash"]));
    assert_eq!(s(json!({ "person": { "hasEmail": true, "hasPhone": true, "hasLinkedin": true } })), v(&["Amy Ash"]));
    assert_eq!(s(json!({ "person": { "hasPhone": true, "hasLinkedin": false } })), Vec::<String>::new());
    let everyone = s(json!({}));
    assert_eq!(s(json!({ "person": { "hasEmail": true } })), everyone);
    assert_eq!(s(json!({ "person": { "hasLinkedin": false } })), everyone.iter().filter(|n| *n != "Amy Ash").cloned().collect::<Vec<_>>());
    assert_eq!(s(json!({ "person": { "hasWorkEmail": false } })), v(&["Gus Gum"]));
    assert_eq!(s(json!({ "person": { "personalEmailOnly": true } })), v(&["Gus Gum"]));
    assert_eq!(s(json!({ "company": { "industries": { "include": ["financial services"] } } })), v(&["Hal Hazel", "Ivy Ivy"]));
    assert_eq!(s(json!({ "company": { "industries": { "exclude": ["software", "retail"] } } })), v(&["Gus Gum", "Hal Hazel", "Ivy Ivy"]));
    assert_eq!(s(json!({ "company": { "employees": { "min": 50, "max": 300 } } })), v(&["Amy Ash", "Ben Birch", "Cal Cedar"]));
    assert_eq!(s(json!({ "company": { "employees": { "bands": ["11-50", "1-10"] } } })), v(&["Dee Dale", "Eve Elm", "Fay Fir"]));
    assert_eq!(s(json!({ "company": { "revenue": { "bands": ["0-1M", "1B+"] } } })), v(&["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]));
    assert_eq!(s(json!({ "company": { "technologies": ["shopify", "salesforce"] } })), v(&["Dee Dale", "Eve Elm", "Hal Hazel", "Ivy Ivy"]));
    assert_eq!(s(json!({ "company": { "domains": { "include": ["https://www.alpha.io"] } }, "keywords": "engineer" })), v(&["Cal Cedar"]));

    // Each facet is counted with every other filter applied but not its own.
    let r = search(&e, json!({ "person": { "countries": ["US"], "department": ["marketing"] }, "facets": ["country", "department", "employees_band", "revenue_band", "email_class", "industry"] }));
    assert_eq!(names(&r), v(&["Dee Dale", "Eve Elm"]));
    assert_eq!(r["facets"]["country"], json!([{ "value": "US", "count": 2 }]));
    let dept: std::collections::HashMap<String, i64> = r["facets"]["department"].as_array().unwrap().iter().map(|x| (x["value"].as_str().unwrap().to_string(), x["count"].as_i64().unwrap())).collect();
    for (k, n) in [("marketing", 2), ("sales", 2), ("executive", 1), ("engineering", 1), ("finance", 1)] {
        assert_eq!(dept.get(k), Some(&n), "{k}");
    }
    assert_eq!(r["facets"]["employees_band"], json!([{ "value": "11-50", "count": 2 }]));
    assert_eq!(r["facets"]["revenue_band"], json!([{ "value": "0-1M", "count": 2 }]));
    assert_eq!(r["facets"]["industry"], json!([{ "value": "Retail", "count": 2 }]));

    // Sorts, and pages with a cursor without repeats or gaps.
    let asc = search(&e, json!({ "sort": { "field": "name", "dir": "asc" }, "limit": 100 }));
    let order = |r: &Value| r["people"].as_array().unwrap().iter().map(|p| p["full_name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(order(&asc), names(&asc));
    let desc = search(&e, json!({ "sort": { "field": "name", "dir": "desc" }, "limit": 100 }));
    let mut rev = names(&desc);
    rev.reverse();
    assert_eq!(order(&desc), rev);
    let by_emp = search(&e, json!({ "sort": { "field": "employees" }, "limit": 3 }));
    let emps: Vec<f64> = by_emp["people"].as_array().unwrap().iter().map(|p| p["company"]["employees"].as_f64().unwrap()).collect();
    assert_eq!(emps, vec![5000.0, 5000.0, 317.0]);
    for sort in [json!({ "field": "name", "dir": "asc" }), json!({ "field": "employees", "dir": "desc" }), json!({ "field": "relevance" }), json!({ "field": "updated" })] {
        let mut seen: Vec<i64> = vec![];
        let mut cursor = Value::Null;
        for _ in 0..10 {
            let page = search(&e, json!({ "sort": sort, "limit": 3, "cursor": cursor }));
            seen.extend(page["people"].as_array().unwrap().iter().map(|p| p["id"].as_i64().unwrap()));
            cursor = page["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        assert_eq!(seen.len(), 10, "{sort}");
        assert_eq!(seen.iter().collect::<std::collections::HashSet<_>>().len(), 10, "{sort}");
    }
    // A first name finds its nicknames and the names it's short for, as whole words.
    assert_eq!(s(json!({ "keywords": "benjamin" })), v(&["Ben Birch"]));
    assert_eq!(s(json!({ "keywords": "ben" })), v(&["Ben Birch"]));
    // A pasted email address or LinkedIn link finds that person exactly (gap G14).
    assert_eq!(s(json!({ "keywords": "Ben@Alpha.io" })), v(&["Ben Birch"]));
    assert_eq!(s(json!({ "keywords": "https://uk.linkedin.com/in/Amy-Ash/?trk=feed" })), v(&["Amy Ash"]));
    assert_eq!(s(json!({ "keywords": "nobody@alpha.io" })), v(&[]));
    // Keywords rank name matches first.
    assert_eq!(s(json!({ "keywords": "alpha", "sort": { "field": "relevance" } })), v(&["Amy Ash", "Ben Birch", "Cal Cedar"]));

    // Keywords through the index on disk give the same answers as scanning the words.
    assert!(e.dir.model.search.text_path().is_some(), "the keyword index is built with the search table");
    for k in ["alpha", "ben", "benjamin", "chief fin", "a", "eng", "sales austin", "nobody", "kitty", "ivy accountant", "o'neill", "x-ray"] {
        let b = json!({ "keywords": k, "limit": 100 });
        let r = search(&e, b.clone());
        let (total, n) = scanned(&e, &b);
        assert_eq!((r["total"].as_i64().unwrap(), names(&r)), (total, n), "{k}");
    }

    // Values for the filter boxes (counts before suppression, like the facets).
    let sug = |b: Value| {
        let mut b = b;
        b["ws"] = json!(e.ws);
        e.ok("climbos_directory_suggest", b)
    };
    assert_eq!(sug(json!({ "field": "state", "prefix": "t" })), json!([{ "value": "TX", "count": 5 }]));
    let tech = sug(json!({ "field": "technology", "prefix": "" }));
    assert!(tech.as_array().unwrap().contains(&json!({ "value": "aws", "count": 3 })));
    assert!(tech.as_array().unwrap().contains(&json!({ "value": "shopify", "count": 2 })));
    assert_eq!(sug(json!({ "field": "industry", "prefix": "fin" })), json!([{ "value": "Financial Services", "count": 2 }]));
    let (st, body) = e.rpc("climbos_directory_suggest", json!({ "ws": e.ws, "field": "nope" }), &caller(OWNER));
    assert_eq!((st, body["message"].clone()), (400, json!("Choose title, company, city, state, industry or technology.")));

    // Members only.
    let (st, body) = e.rpc("climbos_directory_search", json!({ "ws": e.ws }), &caller(STRANGER));
    assert_eq!(st, 403, "{body}");
    let (st, _) = e.rpc("climbos_directory_search", json!({ "ws": "nope" }), &caller(OWNER));
    assert_eq!(st, 403);
    // A viewer may search.
    assert_eq!(e.rpc("climbos_directory_search", json!({ "ws": e.ws, "limit": 1 }), &caller(VIEWER)).0, 200);

    // A team edit changes the title: searches see it at once.
    let amy_id = e.id_of("amy@alpha.io");
    e.dir
        .model
        .add_changes(&[super::super::merged::ChangeInput {
            record_key: "e:amy@alpha.io".into(),
            person_id: Some(amy_id),
            kind: "edit".into(),
            field: Some("title".into()),
            value: Some("Chief Growth Officer".into()),
            source: "edit".into(),
            confidence: Some(1.0),
            ..Default::default()
        }])
        .unwrap();
    e.dir.model.apply_pending(None, None, None).unwrap();
    assert_eq!(s(json!({ "person": { "titles": { "include": ["growth officer"] } } })), v(&["Amy Ash"]));
}

#[test]
fn adds_matching_people_and_adds_to_leads() {
    let Some((e, _g)) = setup("addmatch") else { return };
    let list = e.pg_one("insert into public.lead_lists (workspace_id, name, kind) values ($1, 'Directory adds', 'static') returning id", &[json!(e.ws)])["id"].clone();
    // Bad sizes and lists are refused with the TypeScript's words.
    let (st, body) = e.rpc("climbos_directory_add_matching", json!({ "ws": e.ws, "max": 0 }), &caller(OWNER));
    assert_eq!((st, body["message"].clone()), (400, json!("Add between 1 and 50,000 people at a time.")));
    let (st, body) = e.rpc("climbos_directory_add_matching", json!({ "ws": e.ws, "max": 5, "list_id": "0f8fad5b-d9cb-469f-a165-70867728950e" }), &caller(OWNER));
    assert_eq!((st, body["message"].clone()), (400, json!("That list isn't in this workspace.")));

    let r = e.ok("climbos_directory_add_matching", json!({ "ws": e.ws, "max": 50, "list_id": list, "person": { "countries": ["US"] } }));
    let rid = r["job_request_id"].clone();
    let queued = e.pg_one("select status, payload, progress from public.job_requests where id = $1", std::slice::from_ref(&rid));
    assert_eq!(queued["payload"], json!({ "filters": { "person": { "countries": ["US"] } }, "max": 50, "list_id": list }));
    assert_eq!(queued["progress"]["detail"], json!("Adding up to 50 people"));
    add_matching_task(&e.dir, &json!({ "request_id": rid, "workspace_id": e.ws }), &e.job_ctx()).unwrap();
    let j = e.pg_one("select status, result from public.job_requests where id = $1", &[rid]);
    assert_eq!(j["status"], json!("done"), "{j:?}");
    // Seven US people match; Jon is suppressed, so he is found but never added.
    assert_eq!((j["result"]["added"].clone(), j["result"]["already"].clone(), j["result"]["limited"].clone()), (json!(6), json!(0), json!(0)));
    let history = j["result"]["history"].as_array().unwrap();
    assert!(history.contains(&json!("Finding everyone who matches")) && history.contains(&json!("Adding people to your leads")), "{history:?}");
    assert_eq!(j["result"]["stage"], json!("Done"));
    assert_eq!(j["result"]["detail"], json!("6 people added to leads"));
    assert_eq!(e.pg("select email from public.contacts where workspace_id = $1", &[json!(e.ws)]).len(), 6);
    assert_eq!(e.pg_one("select count(*)::int as n from public.lead_list_members where list_id = $1", &[list])["n"], json!(3));
    // Search now says they're in the workspace, with the contact and the LinkedIn link.
    let amy = search(&e, json!({ "keywords": "amy" }))["people"][0].clone();
    assert_eq!(amy["in_workspace"], json!(true));
    // The first page counts how many of all the matches are already leads (the rest are new), so nobody pays twice.
    let us = search(&e, json!({ "person": { "countries": ["US"] } }));
    assert_eq!(us["held"], json!(6), "{us}");
    let everyone = search(&e, json!({}));
    assert_eq!(everyone["held"], json!(6), "{everyone}");
    assert!(everyone["total"].as_i64().unwrap() > 6);
    // Later pages don't count again.
    let next = search(&e, json!({ "person": { "countries": ["US"] }, "limit": 2 }));
    let later = search(&e, json!({ "person": { "countries": ["US"] }, "limit": 2, "cursor": next["nextCursor"] }));
    assert_eq!(later["held"], Value::Null, "{later}");
    assert!(amy["contact_id"].as_str().is_some_and(is_uuid));
    assert_eq!(amy["linkedin_url"], json!("https://www.linkedin.com/in/amy-ash"));
    // The contacts are linked to the merged record's key.
    let src = e.pg_one("select source from public.contacts where workspace_id = $1 and email = 'amy@alpha.io'", &[json!(e.ws)])["source"].clone();
    assert_eq!(src["record_key"], json!("e:amy@alpha.io"));
    // What Find showed is kept (G4): the person's seniority and department, the company's size, revenue and industry,
    // each with the Directory as its source.
    let amy_lead = e.pg_one(
        "select c.seniority, c.department, c.enrichment->'seniority'->>'source' as sen_src, co.facts->'employees'->>'value' as employees,
           (co.facts->'employees'->>'count')::int as count, co.facts->'revenue'->>'value' as revenue, co.facts->'industry'->>'value' as industry,
           co.facts->'industry'->>'source' as industry_src
         from public.contacts c join public.companies co on co.id = c.company_id where c.workspace_id = $1 and c.email = 'amy@alpha.io'",
        &[json!(e.ws)],
    );
    assert_eq!(amy_lead["seniority"], json!("owner"), "{amy_lead:?}");
    assert_eq!(amy_lead["department"], json!("executive"), "{amy_lead:?}");
    assert_eq!((amy_lead["sen_src"].clone(), amy_lead["employees"].clone(), amy_lead["count"].clone()), (json!("directory"), json!("51-200"), json!(101)), "{amy_lead:?}");
    assert_eq!((amy_lead["revenue"].clone(), amy_lead["industry"].clone(), amy_lead["industry_src"].clone()), (json!("10M-50M"), json!("Software Development"), json!("directory")), "{amy_lead:?}");

    // directory_add_to_leads: an editor adds; the database function's counts come back; again is "already".
    let fay = e.id_of("fay@gamma.ca");
    let gus = e.id_of("gus@gmail.com");
    let r = e.rpc("directory_add_to_leads", json!({ "ws": e.ws, "people": [fay, gus, fay, "x"] }), &caller(EDITOR));
    assert_eq!(r.0, 200, "{}", r.1);
    assert_eq!(r.1["added"].as_i64().unwrap() + r.1["skipped"].as_i64().unwrap(), 2, "{}", r.1);
    let again = e.rpc("directory_add_to_leads", json!({ "ws": e.ws, "people": [fay] }), &caller(EDITOR)).1;
    assert_eq!(again["added"], json!(0));
    let fay_co = e.pg_one("select co.facts->'employees'->>'value' as employees from public.contacts c join public.companies co on co.id = c.company_id where c.workspace_id = $1 and c.email = 'fay@gamma.ca'", &[json!(e.ws)]);
    assert_eq!(fay_co["employees"], json!("1-10"));
    // Someone outside the team is refused by the database function itself.
    let (st, _) = e.rpc("directory_add_to_leads", json!({ "ws": e.ws, "people": [gus] }), &caller(STRANGER));
    assert_ne!(st, 200);

    // matching_ids: every match in name order (Jon left out).
    let ids = matching_ids(&e.dir, &e.ws, &json!({ "person": { "countries": ["US"] } }), 100).unwrap();
    assert_eq!(ids.len(), 6);
    assert!(!ids.contains(&e.id_of("jon@epsilon.com")));
    // Nobody can add leads while the workspace is suspended (can_edit_workspace is false).
    e.pg("update public.workspaces set suspended_at = now() where id = $1", &[json!(e.ws)]);
    let (st, body) = e.rpc("climbos_directory_add_matching", json!({ "ws": e.ws, "max": 5 }), &caller(OWNER));
    assert_eq!((st, body["message"].clone()), (403, json!("Only people on the team can add leads.")));
}

#[test]
fn directory_search_and_company_matches_answer_like_the_sql_functions() {
    let Some((e, _g)) = setup("oldsearch") else { return };
    e.pg("insert into public.suppressions (workspace_id, value, reason) values ($1, 'alpha.io', 'test')", &[json!(e.ws)]);
    e.pg("insert into public.contacts (workspace_id, full_name, email) values ($1, 'Eve', 'eve@beta.co')", &[json!(e.ws)]);
    // The SQL functions read public.directory_people: the same people copied there.
    let all: Vec<i64> = e.q("select id from $people order by id").iter().map(|r| r["id"].as_i64().unwrap()).collect();
    copy_people_to_table(&e.dir, &all).unwrap();
    let owner = caller(OWNER);
    let full = ["email", "phone", "phone_display", "linkedin_url"];
    let tidy = |rows: &Value| -> Vec<Value> {
        let mut v: Vec<Value> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                let mut o = r.as_object().unwrap().clone();
                for k in full {
                    o.remove(k);
                }
                Value::Object(o)
            })
            .collect();
        v.sort_by_key(|r| r["email_masked"].to_string());
        v
    };
    for filters in [json!({}), json!({ "q": "dee" }), json!({ "q": "account delta" }), json!({ "country_q": "us" }), json!({ "company_q": "beta.co" }), json!({ "title_q": "chief" }), json!({ "city_q": "aust", "state_q": "tx" }), json!({ "domain_q": "https://www.beta.co" })] {
        let mut body = filters.clone();
        body["ws"] = json!(e.ws);
        body["lim"] = json!(100);
        let a = e.db.pg.as_role(Role::Authenticated, &owner.claims, |tx| tx.value("select to_jsonb(coalesce(array_agg(to_jsonb(r)), '{}')) as v from public.directory_search(ws => $1::uuid, q => $2, company_q => $3, title_q => $4, city_q => $5, state_q => $6, country_q => $7, domain_q => $8, lim => 100) r", &[
            json!(e.ws), body.get("q").cloned().unwrap_or(Value::Null), body.get("company_q").cloned().unwrap_or(Value::Null), body.get("title_q").cloned().unwrap_or(Value::Null),
            body.get("city_q").cloned().unwrap_or(Value::Null), body.get("state_q").cloned().unwrap_or(Value::Null), body.get("country_q").cloned().unwrap_or(Value::Null), body.get("domain_q").cloned().unwrap_or(Value::Null),
        ], "v"));
        let b = e.ok("directory_search", body);
        let Ok(a) = a else { panic!("the SQL directory_search: {a:?}") };
        assert!(!a.as_array().unwrap().is_empty(), "{filters}");
        assert_eq!(tidy(&b), tidy(&a), "{filters}");
        let mut ka: Vec<String> = a[0].as_object().unwrap().keys().cloned().chain(full.iter().map(|x| x.to_string())).collect();
        ka.sort();
        let mut kb: Vec<String> = b[0].as_object().unwrap().keys().cloned().collect();
        kb.sort();
        assert_eq!(kb, ka, "{filters}");
    }
    // Alpha is suppressed for this workspace; Eve is a contact already.
    let b = e.ok("directory_search", json!({ "ws": e.ws, "lim": 100 }));
    assert!(!b.to_string().contains("alpha.io"));
    let eve = b.as_array().unwrap().iter().find(|r| r["email"] == "eve@beta.co").unwrap();
    assert!(eve["contact_id"].as_str().is_some_and(is_uuid));
    // Paging with after_id walks the list without repeats.
    let p1 = e.ok("directory_search", json!({ "ws": e.ws, "lim": 3 }));
    let last = p1[2]["person_id"].as_i64().unwrap();
    let p2 = e.ok("directory_search", json!({ "ws": e.ws, "lim": 3, "after_id": last }));
    assert_eq!(p1.as_array().unwrap().len(), 3);
    assert!(p2[0]["person_id"].as_i64().unwrap() > last);

    // Company matches: people at the company's domain who aren't contacts yet.
    let company = e.pg_one("insert into public.companies (workspace_id, name, domain) values ($1, 'Beta', 'beta.co') returning id", &[json!(e.ws)])["id"].clone();
    let cb = e.ok("directory_company_matches", json!({ "ws": e.ws, "company": company, "lim": 5 }));
    let ca = e.db.pg.as_role(Role::Authenticated, &owner.claims, |tx| tx.value("select public.directory_company_matches($1::uuid, $2::uuid, 5)::jsonb as v", &[json!(e.ws), company.clone()], "v")).unwrap();
    assert_eq!((cb["domain"].clone(), cb["total"].clone()), (json!("beta.co"), json!(2)));
    assert_eq!(cb["people"].as_array().unwrap().len(), 1, "Eve is a contact already");
    let strip = |v: &Value| -> Value {
        let mut v = v.clone();
        for p in v["people"].as_array_mut().unwrap() {
            let o = p.as_object_mut().unwrap();
            for k in full.iter().chain(["person_id"].iter()) {
                o.remove(*k);
            }
        }
        v
    };
    assert_eq!(strip(&cb), strip(&ca));
    assert_eq!(e.ok("directory_company_matches", json!({ "ws": e.ws, "company": "nope" })), json!({ "domain": null, "total": 0, "people": [] }));
    let (st, _) = e.rpc("directory_company_matches", json!({ "ws": e.ws, "company": company }), &caller(STRANGER));
    assert_eq!(st, 403);
}

#[test]
fn time_in_role_and_distance() {
    let Some((e, _g)) = env("jobstart") else { return };
    let today = today_days();
    let ago = |n: i64| super::super::search_filters::iso_day(today - n);
    let ym = |n: i64| ago(n)[..7].to_string();
    let rows = vec![
        person("ann@acme.io", json!({ "full_name": "Ann Ash", "title": "Chief Technology Officer", "seniority": "c_suite", "department": "engineering", "city": "Austin", "state": "TX", "country": "US", "geo": "30.27,-97.74", "job_start_date": ago(40) })),
        person("bob@beta.co", json!({ "full_name": "Bob Birch", "title": "Vice President Sales", "seniority": "vp", "country": "US", "geo": "40.71,-74.01", "job_start_date": "2017-06" })),
        person("cat@gamma.ca", json!({ "full_name": "Cat Cedar", "title": "Software Engineer", "seniority": "entry", "department": "engineering", "city": "Toronto", "country": "CA", "job_start_date": "2019" })),
        person("dan@delta.com", json!({ "full_name": "Dan Dale", "title": "Marketing Manager", "city": "Denver", "country": "US" })),
        person("eve@epsilon.com", json!({ "full_name": "Eve Elm", "title": "Account Executive", "city": "Round Rock", "country": "US", "geo": "30.5,-97.9" })),
        person("fay@zeta.com", json!({ "full_name": "Fay Fir", "title": "Head of People", "seniority": "head", "city": "Boston", "country": "US", "geo": "42.36,-71.06", "job_start_date": ago(200) })),
        person("gil@eta.com", json!({ "full_name": "Gil Gum", "title": "Chief Executive Officer", "country": "FR", "geo": "48.86,2.35", "job_start_date": "2015-03" })),
        person("hal@theta.com", json!({ "full_name": "Hal Hazel", "title": "Director of Finance", "city": "Chicago", "country": "US", "geo": "41.88,-87.63", "job_start_date": ym(730) })),
    ];
    e.import("Apollo A", &rows);
    let s = |person: Value, facets: Value| search(&e, json!({ "person": person, "facets": facets, "limit": 100 }));
    let v = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    let all = s(json!({}), json!([]));
    assert!(!names(&all).contains(&"Gil Gum".to_string()));
    // The file's seniority and department over the title's.
    assert_eq!((find(&all, "Cat Cedar")["seniority"].clone(), find(&all, "Cat Cedar")["department"].clone()), (json!("entry"), json!("engineering")));
    assert_eq!((find(&all, "Ann Ash")["seniority"].clone(), find(&all, "Ann Ash")["job_start_date"].clone()), (json!("c_suite"), json!(ago(40))));
    // Presets and ranges, a year as 1 January and a month as its 1st, with counts.
    assert_eq!(names(&s(json!({ "timeInRole": { "preset": "3m" } }), json!([]))), v(&["Ann Ash"]));
    assert_eq!(names(&s(json!({ "timeInRole": { "preset": "12m" } }), json!([]))), v(&["Ann Ash", "Fay Fir"]));
    assert_eq!(names(&s(json!({ "timeInRole": { "preset": "1-3y" } }), json!([]))), v(&["Hal Hazel"]));
    assert_eq!(names(&s(json!({ "timeInRole": { "preset": "3y+" } }), json!([]))), v(&["Bob Birch", "Cat Cedar"]));
    assert_eq!(names(&s(json!({ "timeInRole": { "from": "2019-01-01", "to": "2019-01-01" } }), json!([]))), v(&["Cat Cedar"]));
    assert_eq!(names(&s(json!({ "timeInRole": { "from": "2017-06-01", "to": "2017-06-01" } }), json!([]))), v(&["Bob Birch"]));
    let counts = |r: &Value| -> std::collections::BTreeMap<String, i64> { r["facets"]["time_in_role"].as_array().unwrap().iter().map(|f| (f["value"].as_str().unwrap().to_string(), f["count"].as_i64().unwrap())).collect() };
    let r = s(json!({}), json!(["time_in_role"]));
    assert_eq!(counts(&r), [("3m", 1), ("6m", 1), ("12m", 2), ("1-3y", 1), ("3y+", 2)].iter().map(|(k, n)| (k.to_string(), *n)).collect());
    // The counts leave out the Time in role filter itself but keep the others.
    let r2 = s(json!({ "timeInRole": { "preset": "3m" }, "seniority": ["c_suite", "head"] }), json!(["time_in_role"]));
    assert_eq!(r2["total"], json!(1));
    assert_eq!(counts(&r2), [("3m", 1), ("6m", 1), ("12m", 2)].iter().map(|(k, n)| (k.to_string(), *n)).collect());
    // Within a distance of a place, in km or miles; nonsense is ignored rather than matching everyone.
    let austin = |km: f64, unit: Option<&str>| json!({ "lat": 30.27, "lng": -97.74, "label": "Austin, TX", "km": km, "unit": unit });
    assert_eq!(names(&s(json!({ "near": austin(20.0, None) }), json!([]))), v(&["Ann Ash"]));
    assert_eq!(names(&s(json!({ "near": austin(25.0 * 1.609344, Some("mi")) }), json!([]))), v(&["Ann Ash", "Eve Elm"]));
    assert_eq!(names(&s(json!({ "near": { "lat": 40.73, "lng": -74.17, "km": 25, "label": "Newark, NJ" } }), json!([]))), v(&["Bob Birch"]));
    assert_eq!(names(&s(json!({ "near": { "lat": 0, "lng": -140, "km": 100, "label": "Pacific" } }), json!([]))), Vec::<String>::new());
    assert_eq!(s(json!({ "near": { "lat": 999, "lng": 0, "km": 5 } }), json!([]))["total"], all["total"]);
    // Adding Ann to leads copies her job start date and centre.
    let ann = find(&all, "Ann Ash")["id"].clone();
    e.ok("directory_add_to_leads", json!({ "ws": e.ws, "people": [ann] }));
    let c = e.pg_one("select job_start_date::text as d, geo_lat::float8 as lat, geo_lng::float8 as lng from public.contacts where workspace_id = $1 and email = 'ann@acme.io'", &[json!(e.ws)]);
    assert_eq!((c["d"].clone(), c["lat"].as_f64(), c["lng"].as_f64()), (json!(ago(40)), Some(30.27), Some(-97.74)));
}

#[test]
fn held_condition_lists_ids_and_emails() {
    assert_eq!(held_sql(&HeldKeys { ids: vec![], emails: vec![] }), None);
    assert_eq!(held_sql(&HeldKeys { ids: vec![3, 9], emails: vec![] }).unwrap(), "id in (3, 9)");
    assert_eq!(held_sql(&HeldKeys { ids: vec![3], emails: vec!["o'neil@x.io".into()] }).unwrap(), "id in (3) or lower(email) in ('o''neil@x.io')");
}

#[test]
fn findings_saved_during_an_import_show_on_the_page_at_once() {
    let Some((e, _g)) = setup("pending") else { return };
    let amy_id = e.id_of("amy@alpha.io");
    let link = "https://www.linkedin.com/in/amy-ash";
    // An import holds the directory: Enrich saves its finding and can't fold it in.
    let store = e.dir.store.clone();
    let (held_tx, held_rx) = std::sync::mpsc::channel();
    let (go_tx, go_rx) = std::sync::mpsc::channel::<()>();
    let t = std::thread::spawn(move || {
        store.with_lock(|| {
            held_tx.send(()).unwrap();
            go_rx.recv().unwrap();
        })
    });
    held_rx.recv().unwrap();
    e.dir
        .model
        .add_changes(&[super::super::merged::ChangeInput {
            record_key: "e:amy@alpha.io".into(),
            person_id: Some(amy_id),
            kind: "finding".into(),
            field: Some("linkedin_url".into()),
            value: Some(link.into()),
            source: "web".into(),
            confidence: Some(0.9),
            ..Default::default()
        }])
        .unwrap();
    assert!(e.dir.model.apply_pending_now(None).unwrap().is_none(), "the fold waits for the import");
    // The page and the person show it anyway.
    let r = search(&e, json!({ "ids": [amy_id], "limit": 1 }));
    assert_eq!(r["people"][0]["linkedin_url"], json!(link));
    assert_eq!(r["people"][0]["has_linkedin"], json!(true));
    assert_eq!(e.dir.model.person(amy_id).unwrap().unwrap()["linkedin_url"], json!(link));
    go_tx.send(()).unwrap();
    t.join().unwrap();
    // After the import the fold applies it for good.
    e.dir.model.apply_pending(None, None, None).unwrap();
    let r = search(&e, json!({ "ids": [amy_id], "limit": 1 }));
    assert_eq!(r["people"][0]["linkedin_url"], json!(link));
}

// ------------------------------------------------------------------------------------------------ speed (page first)

/// One facet's counts the way search() counted them before (one query per facet): the reference for the one scan.
fn facet_one_query(e: &Env, body: &Value, fname: &str) -> Value {
    let today = today_days();
    let f = compile_filters(body, text_ready(&e.dir), today);
    let others: Vec<_> = f.conds.iter().filter(|x| x.group != fname).collect();
    let wh: String = others.iter().map(|x| format!(" and ({})", x.sql)).collect();
    let fb = search_base(&e.dir, &f.words, others.iter().any(|x| x.company) || search_counts::COMPANY_FACETS.contains(&fname), false, false);
    if fname == "time_in_role" {
        let sql = format!("select {} from {fb} where true{wh}", super::super::search_filters::time_in_role_counts_sql(today));
        let r = with_conn(&e.dir, &f.word_queries, |c| c.rows(&sql, &[])).unwrap().into_iter().next().unwrap_or_default();
        return Value::Array(
            super::super::search_filters::TIME_IN_ROLE_PRESETS
                .iter()
                .map(|p| (p, r.get(*p).and_then(Value::as_f64).unwrap_or(0.0)))
                .filter(|(_, n)| *n > 0.0)
                .map(|(p, n)| json!({ "value": p, "count": num_json(n) }))
                .collect(),
        );
    }
    let expr = if fname == "technologies" { "unnest(technologies)".to_string() } else { search_counts::facet_expr(fname).to_string() };
    let sql = format!(
        "select value, count(*) as count from (select {expr} as value from {fb} where true{wh}) where value is not null and value <> '' group by value order by count desc, value limit 30"
    );
    let got = with_conn(&e.dir, &f.word_queries, |c| c.rows(&sql, &[])).unwrap();
    Value::Array(got.into_iter().map(|g| json!({ "value": g.get("value"), "count": g.get("count") })).collect())
}

#[test]
fn facets_in_one_scan_match_one_query_per_facet() {
    let Some((e, _g)) = setup("one-scan") else { return };
    let today = today_days();
    let ago = |n: i64| super::super::search_filters::iso_day(today - n);
    e.import(
        "Starts",
        &[
            person("sal@alpha.io", json!({ "full_name": "Sal Start", "title": "Sales Manager", "company_name": "Alpha", "company_domain": "alpha.io", "country": "US", "job_start_date": ago(30) })),
            person("tim@beta.co", json!({ "full_name": "Tim Tenure", "title": "Head of Sales", "company_name": "Beta", "company_domain": "beta.co", "country": "US", "job_start_date": "2016" })),
        ],
    );
    let all: Vec<String> = FACETS.iter().map(|f| f.to_string()).collect();
    let bodies = [
        json!({}),
        json!({ "person": { "countries": ["US"], "department": ["marketing"] } }),
        json!({ "person": { "seniority": ["c_suite", "vp", "head"] }, "company": { "industries": { "include": ["retail", "software"] } } }),
        json!({ "keywords": "alpha" }),
        json!({ "company": { "technologies": ["react"], "employees": { "min": 11, "max": 500 } } }),
        json!({ "person": { "timeInRole": { "preset": "12m" }, "emailStatus": ["unverified"], "hasWorkEmail": true } }),
        json!({ "person": { "titles": { "include": ["sales"] }, "states": ["US:TX"] } }),
    ];
    for b in bodies {
        let mut req = b.clone();
        req["facets"] = json!(all);
        req["parts"] = json!("counts");
        let r = search(&e, req);
        for fname in &all {
            assert_eq!(r["facets"][fname], facet_one_query(&e, &b, fname), "{fname} for {b}");
        }
        // The total from the same scan equals a count of the page's rows.
        let mut whole = b.clone();
        whole["limit"] = json!(100);
        whole["parts"] = json!("page");
        let page = search(&e, whole);
        let (total, _) = scanned(&e, &b);
        assert_eq!(r["total"], json!(total), "total for {b}");
        assert!(page["people"].as_array().unwrap().len() as i64 <= total);
    }
}

#[test]
fn counts_plans_estimate_on_small_macs_and_exact_on_big_ones() {
    // A small Mac with a sample: the sample's estimate, labelled; asked for exact: exact.
    let small = total_plan(true, true, true, false);
    assert_eq!(small, TotalPlan { fold_full: false, sample_total: true, exact_alone: false, deadline: None });
    assert_eq!(total_plan(true, true, true, true), TotalPlan { fold_full: false, sample_total: false, exact_alone: true, deadline: None });
    // A big Mac: exact, giving way to the estimate only when the count is slow.
    assert_eq!(total_plan(true, true, false, false), TotalPlan { fold_full: false, sample_total: true, exact_alone: true, deadline: Some(SLOW_COUNT) });
    // Facets over every row (no more than SAMPLE_FACETS_ABOVE people): the exact total comes with them...
    assert_eq!(total_plan(true, false, false, false), TotalPlan { fold_full: true, sample_total: false, exact_alone: false, deadline: None });
    // ...except on a small Mac, which estimates.
    assert_eq!(total_plan(true, false, true, false), TotalPlan { fold_full: false, sample_total: true, exact_alone: false, deadline: None });
    // No sample (a small directory): always exact.
    for small in [true, false] {
        assert_eq!(total_plan(false, false, small, false), TotalPlan { fold_full: true, sample_total: false, exact_alone: false, deadline: None });
    }
    // Estimates need enough of the sample.
    assert_eq!(search_counts::estimate(12.0, 100.0), None);
    assert_eq!(search_counts::estimate(1_000.0, 100.0), Some(100_000.0));
}

#[test]
fn the_page_comes_alone_and_the_counts_after() {
    let Some((e, _g)) = setup("parts") else { return };
    // Even sized as a small Mac, a directory without a sample counts exactly (never an unlabelled estimate).
    set_search_machine(Some(climbos_directory::boost::Machine { cores: 4, memory: 8 * 1024 * 1024 * 1024 }));
    let body = json!({ "person": { "countries": ["US"] }, "facets": ["seniority", "country"], "limit": 3 });
    let mut b = body.clone();
    b["parts"] = json!("page");
    let page = search(&e, b);
    assert_eq!(page["people"].as_array().unwrap().len(), 3);
    assert!(page["nextCursor"].is_string());
    for k in ["total", "facets", "held"] {
        assert!(page.get(k).is_none(), "the page has no {k}");
    }
    let mut c = body.clone();
    c["parts"] = json!("counts");
    let counts = search(&e, c);
    assert!(counts.get("people").is_none() && counts.get("nextCursor").is_none());
    assert_eq!(counts["totalSampled"], json!(false));
    // Both, as older callers ask: the same answer as the two parts.
    let both = search(&e, body);
    set_search_machine(None);
    assert_eq!(both["people"], page["people"]);
    assert_eq!(both["nextCursor"], page["nextCursor"]);
    for k in ["total", "totalIsEstimate", "totalSampled", "held", "facets", "facetsAreEstimates"] {
        assert_eq!(both[k], counts[k], "{k}");
    }
    assert_eq!(counts["total"], json!(scanned(&e, &json!({ "person": { "countries": ["US"] } })).0));
    assert_eq!(counts["held"], json!(0));
}

#[test]
fn answers_come_from_the_cache_until_something_changes() {
    let Some((e, _g)) = setup("cache") else { return };
    let runs = || (PAGE_RUNS.load(Ordering::SeqCst), COUNT_RUNS.load(Ordering::SeqCst));
    let ask = |parts: &str| search(&e, json!({ "person": { "countries": ["US"] }, "facets": ["seniority"], "limit": 100, "parts": parts }));
    let (p0, c0) = runs();
    let first = ask("page");
    let counted = ask("counts");
    assert_eq!(runs(), (p0 + 1, c0 + 1));
    // The same search again (filters in another order count as the same): served from the cache.
    assert_eq!(search(&e, json!({ "limit": 100, "facets": ["seniority"], "parts": "page", "person": { "countries": ["US"] } }))["people"], first["people"]);
    assert_eq!(ask("counts")["total"], counted["total"]);
    assert_eq!(runs(), (p0 + 1, c0 + 1));
    // A workspace suppression: the page is read again, without that person.
    e.pg("insert into public.suppressions (workspace_id, value) values ($1, 'amy@alpha.io')", &[json!(e.ws)]);
    let after = ask("page");
    assert_eq!(runs().0, p0 + 2);
    assert!(!names(&after).contains(&"Amy Ash".to_string()) && names(&first).contains(&"Amy Ash".to_string()));
    // A new lead: the held count is counted again.
    e.ok("directory_add_to_leads", json!({ "ws": e.ws, "people": [find(&first, "Ben Birch")["id"].clone()] }));
    let held = ask("counts");
    assert_eq!(runs().1, c0 + 2);
    assert_eq!(held["held"], json!(1));
    assert_eq!(counted["held"], json!(0));
    // An import changes the Directory: both are worked out again and the new person shows.
    e.import("More", &[p("zed@zeta.com", "Zed Zinc", "Founder", "Zeta", Some("zeta.com"), "Austin", Some("TX"), "US", json!({}))]);
    let fresh = ask("page");
    let recount = ask("counts");
    assert_eq!(runs(), (p0 + 3, c0 + 3));
    assert!(names(&fresh).contains(&"Zed Zinc".to_string()));
    assert_eq!(recount["total"].as_i64().unwrap(), counted["total"].as_i64().unwrap() + 1);
}

#[test]
fn bands_and_facts_for_add_to_leads() {
    let emp: Vec<String> = ["1-10", "11-50", "51-200", "10001+"].iter().map(|x| x.to_string()).collect();
    assert_eq!(band_of(200.0, &emp), (Some("51-200".into()), Some(51.0), Some(200.0)));
    assert_eq!(band_of(20000.0, &emp), (Some("10001+".into()), Some(10001.0), None));
    let rev: Vec<String> = ["0-1M", "1M-10M", "1B+"].iter().map(|x| x.to_string()).collect();
    assert_eq!(band_of(2_500_000.0, &rev).0, Some("1M-10M".into()));
    let row = json!({ "seniority": "vp", "department": "", "industry": "Retail", "employees_n": 12, "revenue_n": null, "founded_y": 1999, "company_linkedin": "https://www.linkedin.com/company/acme" });
    let (p, c) = facts_of(row.as_object().unwrap(), "2026-12-06T00:00:00Z");
    assert_eq!(p, json!({ "seniority": "vp" }));
    assert_eq!(c["employees"]["value"], json!("11-50"));
    assert_eq!(c["founded"], json!({ "value": "1999", "year": 1999, "source": "directory", "at": "2026-12-06T00:00:00Z" }));
    assert_eq!(c["linkedin"]["value"], json!("https://www.linkedin.com/company/acme"));
    assert!(c.get("revenue").is_none());
}
