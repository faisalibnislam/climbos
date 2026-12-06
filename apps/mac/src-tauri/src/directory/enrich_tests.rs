//! enrich.rs and enrich_now.rs (enrich-now.test.ts, enrich-memory.test.ts, the rebuild parts of model.test.ts and
//! job-start-geo.test.ts): the waterfall job in small batches, resuming after a failure, the setup note, pausing when
//! climbOS closes, the rebuild job, Enrich on Directory people (estimates, fresh checks, paid LinkedIn lookups kept
//! and reused, can't-verify emails), and the free checks and profile pick on their own. The mail checks and the web
//! search are stand-ins.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::directory::enrich::*;
use crate::directory::enrich_now::*;
use crate::directory::rpc::{can_edit, require_member};
use crate::directory::rpc_testkit::{caller, env, person, Env, EDITOR, OWNER, STRANGER};
use crate::directory::types::JobCtx;

// ------------------------------------------------------------------------------------------------ pure parts

fn fake_mx(domain: &str) -> Mx {
    match domain {
        "nomail.com" => Mx::NoDomain,
        "broken.com" => Mx::Failed,
        "nullmx.com" => Mx::Records(vec![(".".into(), 0)]),
        _ => Mx::Records(vec![("mx2.example.net".into(), 20), ("MX1.example.net.".into(), 10)]),
    }
}

#[test]
fn free_checks_say_what_they_can() {
    let r: MxResolver = Arc::new(fake_mx);
    let cache = MxCache::default();
    let c = |e: &str| check_email(e, &r, &cache);
    assert_eq!(c("not-an-email").status, "invalid");
    assert_eq!(c("not-an-email").reason, "Not a valid email address.");
    assert!(!is_valid_email_syntax("a@b"));
    assert!(!is_valid_email_syntax("a@@b.com"));
    assert!(is_valid_email_syntax("first.last+x@sub.example.co.uk"));
    let ok = c("Jane@Acme.com");
    assert_eq!((ok.status.as_str(), ok.email.as_str(), ok.mx), ("unknown", "jane@acme.com", Some(true)));
    assert_eq!(ok.mx_hosts, vec!["mx1.example.net".to_string(), "mx2.example.net".to_string()]);
    assert_eq!(c("jane@nomail.com").reason, "The domain doesn't accept email.");
    assert_eq!(c("jane@nullmx.com").status, "invalid");
    assert_eq!(c("jane@broken.com").reason, "Couldn't look up the domain's mail servers.");
    assert_eq!(c("x@mail.guerrillamail.com").reason, "A throwaway email service.");
    assert_eq!(c("info.london@acme.com").reason, "A shared team address, not a person.");
    assert!(is_role_address("sales-uk@x.com") && is_role_address("office2@x.com") && !is_role_address("jane@x.com"));
    assert_eq!(cache.len(), 5);
    assert_eq!(to_db_status("unknown"), "unverified");
}

#[test]
fn names_profiles_and_keys() {
    assert_eq!(split_name("Dr Sarah O'Neill, BDS"), Some(("Sarah".into(), Some("O'Neill".into()))));
    assert_eq!(split_name("John J. Smith Jr."), Some(("John".into(), Some("Smith".into()))));
    assert_eq!(split_name("Dee"), Some(("Dee".into(), None)));
    assert_eq!(split_name("  "), None);
    assert_eq!(fold("Zoë O'Brien"), "zoe obrien");
    assert_eq!(linkedin_profile_url("https://uk.linkedin.com/in/Jane-Doe/").as_deref(), Some("https://www.linkedin.com/in/jane-doe"));
    assert_eq!(linkedin_profile_url("https://www.linkedin.com/company/acme"), None);
    assert_eq!(linkedin_profile_url("https://notlinkedin.com/in/x"), None);
    let results = vec![
        SearchResult { title: "Ben Birch - VP Sales - Alpha | LinkedIn".into(), url: "https://www.linkedin.com/in/ben-birch-example".into(), snippet: "VP Sales at Alpha.".into() },
        SearchResult { title: "Ben Other - Beta".into(), url: "https://www.linkedin.com/in/ben-other".into(), snippet: "Beta".into() },
    ];
    let m = pick_profile(&results, "Ben", Some("Birch"), Some("Alpha"), Some("alpha.io")).unwrap();
    assert_eq!((m.url.as_str(), m.confidence), ("https://www.linkedin.com/in/ben-birch-example", 0.8));
    assert_eq!(pick_profile(&results, "Ben", Some("Birch"), Some("Gamma"), None), None);
    let dee = vec![SearchResult { title: "Dee - Founder - Gamma | LinkedIn".into(), url: "https://www.linkedin.com/in/dee-gamma".into(), snippet: "Founder at Gamma.".into() }];
    assert_eq!(pick_profile(&dee, "Dee", None, Some("Gamma"), Some("gamma.io")).unwrap().confidence, 0.55);
    let seen = Arc::new(Mutex::new(vec![]));
    let s2 = seen.clone();
    let search: WebSearch = Arc::new(move |q: &str| {
        s2.lock().unwrap().push(q.to_string());
        Ok(vec![])
    });
    assert_eq!(find_linkedin_profile("Ben Birch", "Ben", Some("Birch"), None, Some("www.alpha.io"), &search).unwrap(), None);
    assert_eq!(seen.lock().unwrap()[0], "\"Ben Birch\" \"alpha\" site:linkedin.com/in");
    assert_eq!(parse_reacher_key(Some("https://r.example.com/ | s3cret")).map(|c| (c.base_url, c.secret)), Some(("https://r.example.com".into(), Some("s3cret".into()))));
    assert_eq!(parse_reacher_key(Some(r#"{"url": "http://r:8080", "secret": ""}"#)).map(|c| c.secret), Some(None));
    assert_eq!(parse_reacher_key(Some("nope")), None);
    assert_eq!(parse_dataforseo_key(Some("me@x.com:pw")), Some(("me@x.com".into(), "pw".into())));
    assert_eq!(parse_dataforseo_key(Some(":pw")), None);
}

#[test]
fn notes_times_and_sentences() {
    assert_eq!(enrich_setup_note(0, true, true).as_deref(), Some("No LinkedIn lookups: this run's search budget was 0."));
    assert_eq!(enrich_setup_note(10, true, true), None);
    assert!(enrich_setup_note(0, false, true).unwrap().contains("budget was 0, and no web search key"));
    let n = enrich_setup_note(25, false, false).unwrap();
    assert!(n.contains("No LinkedIn lookups: add a web search key") && n.contains("Mailbox checks are off: add the Reacher key"));
    assert_eq!(left(12_000.0), "about 15 s left");
    assert_eq!(left(240_000.0), "about 4 min left");
    assert_eq!(left(3_900_000.0), "about 1 h 5 min left");
    assert_eq!(left(0.0), "");
    assert_eq!(outcome("linkedin", "paid_off", None, None)["text"], "Find the LinkedIn profile (Web search (Serper or DataForSEO)) is paid, not included");
    assert_eq!(outcome("verify", "fresh", None, Some(0))["text"], "Email verified today, skipped");
    assert_eq!(outcome("verify", "fresh", None, Some(4))["text"], "Email verified 4 days ago, skipped");
    assert_eq!(paid_line(&json!({ "web_search": 1 }), &["LinkedIn saved".into()]), "Paid: 1 web search: LinkedIn saved.");
    assert_eq!(paid_line(&json!({ "web_search": 3 }), &["LinkedIn saved".into(), "No LinkedIn found".into(), "LinkedIn saved".into()]), "Paid: 3 web searches: LinkedIn saved (2), No LinkedIn found (1).");
    assert_eq!(paid_line(&json!({}), &[]), "");
    let est = build_estimate(3, 3, 0, 4, Some(2));
    assert_eq!(est["fits"], false);
    assert_eq!(est["refusal"], "This would need up to 4 Web search (Serper or DataForSEO) searches with 2 left this month. Untick \"Include paid lookups\", choose fewer, or ask an Owner or Admin to raise the cap in Admin › Data sources.");
    let t = totals_of(&[json!({ "outcomes": [{ "status": "updated" }], "paid": { "web_search": 1 } }), json!({ "outcomes": [{ "status": "fresh" }, { "status": "paid_off" }], "paid": {} })]);
    assert_eq!((t["updated"].clone(), t["allFresh"].clone(), t["paid"].clone()), (json!(1), json!(1), json!({ "web_search": 1 })));
    assert_eq!(run_sentence(&t, false, 2, ""), "Enrichment done: 1 updated, 1 already fresh.");
    assert_eq!(run_sentence(&t, true, 1, "Paid: 1 web search."), "Enrichment cancelled after 1 record: 1 updated, 1 already fresh. Paid: 1 web search.");
    let mut a = CallAllowance::new(&[("web_search".into(), 1)]);
    assert!(a.take("web_search") && !a.take("web_search"));
    assert_eq!(a.used(), json!({ "web_search": 1 }));
    assert_eq!(age_days(Some("2026-12-01 10:00:00+00"), parse("2026-12-03T11:00:00Z")), Some(2));
    assert!(is_fresh("verify", Some("2026-12-01T10:00:00Z"), parse("2026-12-03T11:00:00Z"), false));
    assert!(!is_fresh("verify", Some("2026-12-01T10:00:00Z"), parse("2026-12-03T11:00:00Z"), true));
    assert!(!day_month("2026-09-15T12:00:00Z").is_empty());
    assert!(day_month("2026-09-15T12:00:00Z").ends_with("Sept"));
}

fn parse(iso: &str) -> f64 {
    crate::directory::linkedin_review::parse_timestamp_ms(iso).unwrap() as f64
}

#[test]
fn polite_queue_backs_off_when_a_server_says_too_many() {
    let q = PoliteQueue::new(10, 2);
    let tries = Mutex::new(0);
    let r = q.run("mx.a", || {
        let mut t = tries.lock().unwrap();
        *t += 1;
        if *t < 3 { Err("450 too many connections".to_string()) } else { Ok(*t) }
    });
    assert_eq!(r, Ok(3));
    // The wait doubled for that domain (1 s, then 2 s): about 3 s spent waiting.
    assert!(q.waited_ms() >= 2900, "{}", q.waited_ms());
    let r: Result<(), String> = q.run("mx.b", || Err("mailbox does not exist".into()));
    assert_eq!(r, Err("mailbox does not exist".into()));
}

// ------------------------------------------------------------------------------------------------ the directory_enrich job

fn valid_check(seen: Arc<Mutex<Vec<String>>>, fail_after: Arc<Mutex<usize>>) -> CheckEmail {
    Arc::new(move |email: &str, _: &MxCache| {
        let mut s = seen.lock().unwrap();
        if s.len() >= *fail_after.lock().unwrap() {
            return Err("Out of memory: simulated".into());
        }
        s.push(email.to_string());
        Ok(EmailCheck::simple(email, "valid"))
    })
}

fn start_enrich(e: &Env, dataset: Option<&str>, budget: i64, recheck: bool) -> String {
    let owner = caller(OWNER);
    let id = e
        .db
        .pg
        .as_role(crate::db::Role::Authenticated, &owner.claims, |tx| {
            tx.value("select public.admin_directory_start_enrich($1::uuid, 250000, $2, $3) as id", &[json!(dataset), json!(budget), json!(recheck)], "id")
        })
        .unwrap();
    let id = id.as_str().unwrap().to_string();
    // The test runs the task itself (no runner here).
    e.pg("update public.directory_jobs set status = 'queued' where id = $1", &[json!(id)]);
    id
}

fn job_row(e: &Env, id: &str) -> Value {
    Value::Object(e.pg_one("select status, error, attempts, progress, result from public.directory_jobs where id = $1", &[json!(id)]))
}

#[test]
fn enriches_in_batches_resumes_after_a_failure_and_says_why_nothing_was_paid() {
    let Some((e, _g)) = env("enrich-job") else { return };
    let people: Vec<Value> = (0..23).map(|i| person(&format!("person.{i}@company{}.com", i % 3), json!({ "full_name": format!("First{i} Last{i}"), "company_name": format!("Company {}", i % 3), "country": "US" }))).collect();
    let ds = e.import("Apollo-like", &people);
    // A person in another dataset only: a per-dataset run leaves them out.
    e.import("Other", &[person("solo@elsewhere.com", json!({ "full_name": "Solo One", "country": "US" }))]);

    let seen = Arc::new(Mutex::new(vec![]));
    let fail_after = Arc::new(Mutex::new(usize::MAX));
    let deps = EnrichDeps { check_email: Some(valid_check(seen.clone(), fail_after.clone())), progress_every_ms: Some(20), batch_size: Some(5), concurrency: Some(2), ..Default::default() };
    let id = start_enrich(&e, Some(&ds), 0, false);
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &e.job_ctx()).unwrap();
    let j = job_row(&e, &id);
    assert_eq!(j["status"], "done", "{j}");
    assert_eq!(j["error"], Value::Null);
    assert_eq!(j["progress"]["processed"], 23);
    assert_eq!(j["progress"]["valid"], 23);
    assert_eq!(j["progress"]["finished"], true);
    assert_eq!(j["progress"]["detail"], "23 people checked · 23 findings saved (0 from other records, 0 LinkedIn profiles)");
    assert_eq!(j["progress"]["history"], json!(["Looking up the directory", "Checking emails", "Saving findings"]));
    assert_eq!(e.q("select count(*)::int as n from $people where email_status = 'valid'")[0]["n"], 23);
    // Why no paid checks were made, with the link to set them up.
    assert!(j["progress"]["note"].as_str().unwrap().contains("No LinkedIn lookups: this run's search budget was 0, and no web search key"));
    assert!(j["progress"]["note"].as_str().unwrap().contains("Mailbox checks are off: add the Reacher key"));
    assert_eq!(j["progress"]["setup_link"], SETUP_LINK);

    // A second run of the same dataset checks nobody again (they were checked); the whole directory with recheck does.
    seen.lock().unwrap().clear();
    let again = start_enrich(&e, Some(&ds), 0, false);
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": again }), &e.job_ctx()).unwrap();
    assert_eq!(job_row(&e, &again)["progress"]["processed"], 0);
    let all = start_enrich(&e, None, 0, true);
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": all }), &e.job_ctx()).unwrap();
    assert_eq!(job_row(&e, &all)["progress"]["processed"], 24);
    assert_eq!(e.q("select count(*)::int as n, count(distinct id)::int as d from $people")[0], json!({ "n": 24, "d": 24 }).as_object().unwrap().clone());

    // The only attempt fails in the third batch: two batches (10 people) are saved, and the job is failed.
    seen.lock().unwrap().clear();
    *fail_after.lock().unwrap() = 12;
    let id = start_enrich(&e, Some(&ds), 0, true);
    let one_try = JobCtx { attempts: 1, max_attempts: 1, ..Default::default() };
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &one_try).unwrap();
    let j = job_row(&e, &id);
    assert_eq!(j["status"], "failed");
    assert_eq!(j["error"], "Out of memory: simulated");
    assert_eq!(j["progress"]["processed"], 10);
    let last_id = j["progress"]["last_id"].as_i64().unwrap();
    assert!(last_id > 0);
    // Retry (as climbos_directory_retry_job does): queued again with its progress; it carries on after the last batch.
    e.pg("update public.directory_jobs set status = 'queued', attempts = 0, error = null, finished_at = null, progress = progress || '{\"stage\": \"Waiting to start\", \"detail\": \"Retrying\"}'::jsonb where id = $1", &[json!(id)]);
    *fail_after.lock().unwrap() = usize::MAX;
    let before = seen.lock().unwrap().len();
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &e.job_ctx()).unwrap();
    let j = job_row(&e, &id);
    assert_eq!(j["status"], "done");
    assert_eq!(j["progress"]["processed"], 23);
    assert_eq!(seen.lock().unwrap().len() - before, 13);

    // climbOS closing mid-run: the job goes back to the queue, paused, and says where it carries on.
    let id = start_enrich(&e, Some(&ds), 0, true);
    let closing = JobCtx { attempts: 1, max_attempts: 3, abort: Arc::new(AtomicBool::new(true)), ..Default::default() };
    assert!(run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &closing).is_err());
    let j = job_row(&e, &id);
    assert_eq!(j["status"], "queued");
    assert_eq!(j["progress"]["stage"], "Paused");
    assert_eq!(j["progress"]["detail"], "climbOS closed. It carries on after 0 people when climbOS opens again.");
    closing.abort.store(false, Ordering::SeqCst);
    // Opened again, it carries on and finishes.
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &e.job_ctx()).unwrap();
    assert_eq!(job_row(&e, &id)["status"], "done");

    // A paid run: a LinkedIn profile found by web search, within the budget.
    let found: WebSearch = Arc::new(|q: &str| {
        Ok(if q.contains("First1 Last1") {
            vec![SearchResult { title: "First1 Last1 - Engineer - Company 1 | LinkedIn".into(), url: "https://www.linkedin.com/in/first1-last1".into(), snippet: "Company 1".into() }]
        } else {
            vec![]
        })
    });
    let paid = EnrichDeps { search_service: Some(Arc::new(move || Some(WebSearchService { available: true, search: found.clone() }))), ..deps.clone() };
    let id = start_enrich(&e, Some(&ds), 3, true);
    run_enrich(&e.dir.model, &paid, &json!({ "directory_job_id": id }), &e.job_ctx()).unwrap();
    let j = job_row(&e, &id);
    assert_eq!(j["progress"]["searches_used"], 3);
    assert_eq!(j["progress"]["linkedin_found"], 1);
    assert!(!j["progress"]["note"].as_str().unwrap().contains("LinkedIn lookups"));
    assert_eq!(e.q("select linkedin_url from $people where email = 'person.1@company1.com'")[0]["linkedin_url"], "https://www.linkedin.com/in/first1-last1");
}

#[test]
fn rebuild_job_has_a_bar_and_says_what_it_rebuilt() {
    let Some((e, _g)) = env("rebuild-job") else { return };
    e.import("Rebuild A", &[person("a@rb.com", json!({ "full_name": "Ann Rb", "title": "CEO", "country": "US" })), person("b@rb.com", json!({ "full_name": "Bo Rb", "country": "US" }))]);
    e.import("Rebuild B", &[person("a@rb.com", json!({ "full_name": "Ann Rb", "title": "CTO", "country": "US" }))]);
    let queue = |full: bool| {
        let id = e.pg_one(
            "insert into public.directory_jobs (kind, requested_by, payload, progress) values ('directory_rebuild', $1, $2::jsonb, '{}'::jsonb) returning id::text as id",
            &[json!(OWNER), json!(json!({ "full": full }).to_string())],
        )["id"]
            .as_str()
            .unwrap()
            .to_string();
        run_rebuild(&e.dir.model, &json!({ "directory_job_id": id }), &e.job_ctx(), Some(20)).unwrap();
        job_row(&e, &id)
    };
    let j = queue(true);
    assert_eq!(j["status"], "done", "{j}");
    assert_eq!(j["progress"]["mode"], "full");
    assert_eq!(j["progress"]["people"], 2);
    assert_eq!(j["progress"]["detail"], "2 merged people rebuilt with the new trust ranking");
    assert_eq!(j["result"], j["progress"]);
    let j = queue(false);
    assert_eq!(j["status"], "done");
    let d = j["progress"]["detail"].as_str().unwrap();
    assert!(d.ends_with("rebuilt with the new trust ranking") || d.contains("couldn't change"), "{d}");
    // A job that isn't queued any more (stopped) isn't run.
    let id = e.pg_one("insert into public.directory_jobs (kind, status, payload) values ('directory_rebuild', 'failed', '{}'::jsonb) returning id::text as id", &[])["id"].as_str().unwrap().to_string();
    run_rebuild(&e.dir.model, &json!({ "directory_job_id": id }), &e.job_ctx(), None).unwrap();
    assert_eq!(job_row(&e, &id)["status"], "failed");
}

// ------------------------------------------------------------------------------------------------ Enrich on Directory people

/// The Directory's own job_requests kind, as search.rs adds it when the Directory opens (SEARCH_SQL).
fn allow_enrich_now_kind(e: &Env) {
    e.db.pg
        .exec_schema(
            r"do $$
declare def text; kinds text[];
begin
  select pg_catalog.pg_get_constraintdef(c.oid) into def
  from pg_catalog.pg_constraint c where c.conname = 'job_requests_kind_check' and c.conrelid = 'public.job_requests'::regclass;
  select array_agg(distinct x.k order by x.k) into kinds from (
    select (regexp_matches(coalesce(def, ''), '''([a-z_]+)''', 'g'))[1] as k
    union select unnest(string_to_array((regexp_match(coalesce(def, ''), '''\{([a-z_,]*)\}'''))[1], ','))
    union select 'directory_enrich_now'
  ) x where x.k <> '';
  alter table public.job_requests drop constraint if exists job_requests_kind_check;
  execute format('alter table public.job_requests add constraint job_requests_kind_check check (kind = any (%L::text[]))', kinds);
end;
$$;",
        )
        .unwrap();
}

struct Run<'a> {
    e: &'a Env,
    deps: EnrichNowDeps,
}

impl Run<'_> {
    fn go(&self, body: Value, who: &str) -> Value {
        let mut b = body.as_object().cloned().unwrap();
        b.insert("ws".into(), json!(self.e.ws));
        let (s, v) = self.e.rpc("climbos_directory_enrich_now", Value::Object(b), &caller(who));
        assert_eq!(s, 200, "{v}");
        let rid = v["job_request_id"].as_str().unwrap().to_string();
        run_enrich_now(&self.e.dir.model, &self.deps, &json!({ "request_id": rid, "workspace_id": self.e.ws }), &self.e.job_ctx()).unwrap();
        Value::Object(self.e.pg_one("select status, result, error from public.job_requests where id = $1", &[json!(rid)]))
    }
}

fn texts(r: &Value, id: i64) -> Vec<String> {
    r["result"]["items"].as_array().unwrap().iter().find(|i| i["ref"] == format!("directory:{id}")).unwrap()["outcomes"].as_array().unwrap().iter().map(|o| o["text"].as_str().unwrap().to_string()).collect()
}

#[test]
fn enrich_now_updates_the_directory_record_for_the_team() {
    let Some((e, _g)) = env("enrich-now") else { return };
    allow_enrich_now_kind(&e);
    // The editor is on the team as a member: they can enrich, but not include paid lookups.
    e.pg("insert into public.team_members (user_id, role) values ($1, 'member') on conflict (user_id) do update set role = 'member'", &[json!(EDITOR)]);
    e.import(
        "Fixture set",
        &[
            person("amy@alpha.io", json!({ "full_name": "Amy Ash", "title": "Chief Executive Officer", "company_name": "Alpha", "company_domain": "alpha.io", "phone": "+15125550001", "linkedin_url": "https://linkedin.com/in/amy-ash", "country": "US" })),
            person("ben@alpha.io", json!({ "full_name": "Ben Birch", "title": "Vice President Sales", "company_name": "Alpha", "company_domain": "alpha.io", "country": "US" })),
            person("cal@beta.co", json!({ "full_name": "Cal Cedar", "title": "Engineer", "company_name": "Beta", "company_domain": "beta.co", "country": "US" })),
            // One name only: a profile can match the first name and the company, not more (a possible match).
            person("dee@gamma.io", json!({ "full_name": "Dee", "title": "Founder", "company_name": "Gamma", "company_domain": "gamma.io", "country": "US" })),
            // A catch-all mail server: the check can't say.
            person("eve@delta.io", json!({ "full_name": "Eve Elm", "title": "Engineer", "company_name": "Delta", "company_domain": "delta.io", "country": "US" })),
        ],
    );
    let checks = Arc::new(Mutex::new(Vec::<String>::new()));
    let searches = Arc::new(Mutex::new(Vec::<String>::new()));
    let (c2, s2) = (checks.clone(), searches.clone());
    let search: WebSearch = Arc::new(move |q: &str| {
        s2.lock().unwrap().push(q.to_string());
        Ok(if q.contains("Ben Birch") {
            vec![SearchResult { title: "Ben Birch - VP Sales - Alpha | LinkedIn".into(), url: "https://www.linkedin.com/in/ben-birch-example".into(), snippet: "Ben Birch. VP Sales at Alpha. Austin, Texas.".into() }]
        } else if q.contains("\"Dee\"") {
            vec![SearchResult { title: "Dee - Founder - Gamma | LinkedIn".into(), url: "https://www.linkedin.com/in/dee-gamma".into(), snippet: "Founder at Gamma.".into() }]
        } else {
            vec![]
        })
    });
    let enrich = EnrichDeps {
        check_email: Some(Arc::new(move |email: &str, _: &MxCache| {
            c2.lock().unwrap().push(email.to_string());
            Ok(EmailCheck::simple(email, if email.ends_with("@delta.io") { "unknown" } else { "valid" }))
        })),
        search_service: Some(Arc::new(move || Some(WebSearchService { available: true, search: search.clone() }))),
        ..Default::default()
    };
    let mut deps = EnrichNowDeps::new(enrich);
    // "All matching" comes from Find's search (search.rs), as in the app.
    let dir = e.dir.clone();
    deps.matching_ids = Some(Arc::new(move |ws: &str, f: &Value, max: usize| crate::directory::search::matching_ids(&dir, ws, f, max).map_err(|e| e.message)));
    let r = Run { e: &e, deps };
    let (ben, cal, dee, eve) = (e.id_of("ben@alpha.io"), e.id_of("cal@beta.co"), e.id_of("dee@gamma.io"), e.id_of("eve@delta.io"));

    // Estimates first: the LinkedIn searches the tick would add, against the workspace's searches.
    let x = r.go(json!({ "person_ids": [ben, cal], "dry_run": true }), OWNER);
    assert_eq!(x["status"], "done");
    let row = &x["result"]["estimate"]["rows"][0];
    assert_eq!((row["provider"].clone(), row["calls"].clone(), row["source"].clone(), row["fits"].clone()), (json!("web_search"), json!(2), json!("workspace"), json!(true)));
    assert_eq!(x["result"]["estimate"]["rows"].as_array().unwrap().len(), 1);
    assert!(checks.lock().unwrap().is_empty());

    // Free sources only without the tick; change rows made by the member; nobody added to leads.
    let before = e.pg_one("select count(*)::int as n from public.directory_changes", &[])["n"].as_i64().unwrap();
    let x = r.go(json!({ "person_ids": [ben] }), EDITOR);
    assert_eq!(x["status"], "done", "{x}");
    assert_eq!(texts(&x, ben), vec!["Other records: nothing to add", "Email checked: valid", "Find the LinkedIn profile (Web search (Serper or DataForSEO)) is paid, not included"]);
    assert_eq!(*checks.lock().unwrap(), vec!["ben@alpha.io".to_string()]);
    assert!(searches.lock().unwrap().is_empty());
    // The email_status finding and the address's own verdict (email_verdict), both made by the member.
    assert_eq!(e.pg_one("select count(*)::int as n from public.directory_changes", &[])["n"].as_i64().unwrap(), before + 2);
    let verdict = e.pg_one("select value, source, made_by::text from public.directory_changes where field = 'email_verdict' order by made_at desc limit 1", &[]);
    assert_eq!(Value::Object(verdict), json!({ "value": "ben@alpha.io|valid", "source": "email_check", "made_by": EDITOR }));
    let last = e.pg_one("select field, value, source, made_by::text, workspace_id::text from public.directory_changes where field = 'email_status' order by made_at desc limit 1", &[]);
    assert_eq!(Value::Object(last), json!({ "field": "email_status", "value": "valid", "source": "email_check", "made_by": EDITOR, "workspace_id": e.ws }));
    assert!(e.pg("select 1 from public.contacts where workspace_id = $1", &[json!(e.ws)]).is_empty());

    // An email checked within the window is skipped unless forced.
    checks.lock().unwrap().clear();
    assert!(texts(&r.go(json!({ "person_ids": [ben] }), OWNER), ben).contains(&"Email verified today, skipped".to_string()));
    assert!(checks.lock().unwrap().is_empty());
    r.go(json!({ "person_ids": [ben], "force": true }), OWNER);
    assert_eq!(*checks.lock().unwrap(), vec!["ben@alpha.io".to_string()]);

    // With the tick (Owner or Admin only): the LinkedIn profile is found and folded into the merged record.
    let (s, v) = e.rpc("climbos_directory_enrich_now", json!({ "ws": e.ws, "person_ids": [ben], "include_paid": true }), &caller(EDITOR));
    assert_eq!((s, v["message"].clone()), (403, json!("Only an Owner or Admin can include paid lookups. Run it with free sources, or ask one of them.")));
    let x = r.go(json!({ "person_ids": [ben], "include_paid": true }), OWNER);
    assert!(texts(&x, ben).contains(&"LinkedIn saved".to_string()));
    assert_eq!(x["result"]["paid_used"], json!({ "web_search": 1 }));
    assert_eq!(x["result"]["cost"], "Paid: 1 web search: LinkedIn saved.");
    assert_eq!(x["result"]["message"], "Enrichment done: 1 updated. Paid: 1 web search: LinkedIn saved.");
    assert_eq!(x["result"]["touched"], json!({ "directory_person_ids": [ben] }));
    assert_eq!(searches.lock().unwrap().len(), 1);
    assert_eq!(e.q(&format!("select linkedin_url from $people where id = {ben}"))[0]["linkedin_url"], "https://www.linkedin.com/in/ben-birch-example");
    assert!(e.pg("select 1 from public.contacts where workspace_id = $1", &[json!(e.ws)]).is_empty());

    // A possible match is kept for review, not saved; a re-run within 30 days (even forced) reuses the paid search.
    searches.lock().unwrap().clear();
    let x = r.go(json!({ "person_ids": [dee], "include_paid": true }), OWNER);
    assert!(texts(&x, dee).contains(&"Possible LinkedIn: review".to_string()));
    assert_eq!(x["result"]["cost"], "Paid: 1 web search: Possible LinkedIn to review.");
    assert_eq!(e.q(&format!("select linkedin_url from $people where id = {dee}"))[0]["linkedin_url"], Value::Null);
    let dee_key = "e:dee@gamma.io".to_string();
    let states = crate::directory::linkedin_review::linked_in_states(&e.db.pg, std::slice::from_ref(&dee_key)).unwrap();
    let cand = crate::directory::linkedin_review::candidate_of(states.get(&dee_key), false).unwrap();
    assert_eq!(cand.url.as_deref(), Some("https://www.linkedin.com/in/dee-gamma"));
    let again = r.go(json!({ "person_ids": [dee], "include_paid": true, "force": true }), OWNER);
    assert_eq!(searches.lock().unwrap().len(), 1);
    assert_eq!(again["result"]["paid_used"], json!({}));
    assert_eq!(again["result"]["cost"], "");
    let said = texts(&again, dee).join(" ");
    assert!(said.contains("LinkedIn search from ") && said.contains(" reused, no new charge: Possible LinkedIn: review"), "{said}");
    let est = r.go(json!({ "person_ids": [dee], "include_paid": true, "dry_run": true }), OWNER);
    assert_eq!(est["result"]["estimate"]["rows"], json!([]));
    // The member who can edit accepts it: saved to the record at once.
    let member = caller(EDITOR);
    let pg = e.db.pg.clone();
    let pg2 = e.db.pg.clone();
    let decide = |url: &str| {
        crate::directory::linkedin_review::linked_in_decide(
            &e.dir.model,
            &json!({ "ws": e.ws, "id": dee, "url": url, "decision": "accept" }),
            &member,
            &|c, w| require_member(&pg, c, Some(&json!(w))).map(|_| ()),
            &|c, w| can_edit(&pg2, c, w),
        )
    };
    assert_eq!(decide("https://www.linkedin.com/in/other").unwrap_err().status, 409);
    decide("https://www.linkedin.com/in/dee-gamma").unwrap();
    assert_eq!(e.q(&format!("select linkedin_url from $people where id = {dee}"))[0]["linkedin_url"], "https://www.linkedin.com/in/dee-gamma");

    // An email no server will confirm is stored as checked with its date (can't verify), not "not checked".
    let x = r.go(json!({ "person_ids": [eve] }), OWNER);
    assert!(texts(&x, eve).contains(&"Email checked: can't verify (the server won't say)".to_string()));
    assert_eq!(e.q(&format!("select email_status from $people where id = {eve}"))[0]["email_status"], "unverified");
    let checked = |k: &str| e.pg("select 1 from public.directory_changes where record_key = $1 and field = 'email_status' and source in ('email_check', 'reacher')", &[json!(k)]).len();
    assert_eq!(checked("e:eve@delta.io"), 1);
    assert_eq!(checked("e:cal@beta.co"), 0);

    // All matching: everyone a Find search matches.
    let x = r.go(json!({ "filters": { "keywords": "alpha" }, "dry_run": true }), OWNER);
    assert_eq!(x["result"]["estimate"]["targets"], 2);

    // The checks of the RPC.
    // Someone not on the team doesn't see the workspace (every team member can edit every workspace).
    let (s, v) = e.rpc("climbos_directory_enrich_now", json!({ "ws": e.ws, "person_ids": [ben] }), &caller(STRANGER));
    assert_eq!((s, v["message"].clone()), (403, json!("Workspace not found.")));
    let (s, v) = e.rpc("climbos_directory_enrich_now", json!({ "ws": e.ws }), &caller(OWNER));
    assert_eq!((s, v["message"].clone()), (400, json!("Pick at least one person.")));
    let (s, v) = e.rpc("climbos_directory_enrich_now", json!({ "ws": "nope", "person_ids": [ben] }), &caller(OWNER));
    assert_eq!((s, v["message"].clone()), (403, json!("Workspace not found.")));
    // A run whose people are all gone has nothing to do.
    let x = r.go(json!({ "person_ids": [999_999] }), OWNER);
    assert_eq!((x["status"].clone(), x["result"]["message"].clone()), (json!("done"), json!("Enrichment done: nothing to do.")));
}

// ------------------------------------------------------------------------------------------------ every email

#[test]
fn every_email_is_checked_and_a_verified_address_becomes_the_best() {
    let Some((e, _g)) = env("enrich-every-email") else { return };
    allow_enrich_now_kind(&e);
    let ann = json!({ "full_name": "Ann Lee", "company_name": "Annco", "company_domain": "annco.com", "country": "US", "linkedin_url": "linkedin.com/in/ann-lee-1" });
    // Three addresses for Ann (the same LinkedIn profile merges them); the newest is the best one so far.
    e.import("First", &[person("ann.lee@annco.com", ann.clone())]);
    e.import("Second", &[person("ann.lee@gmail.com", ann.clone()), person("bo@boco.com", json!({ "full_name": "Bo Ray", "company_name": "Boco", "company_domain": "boco.com", "country": "US" }))]);
    e.import("Third", &[person("ann@blocked.com", ann.clone())]);
    let before = e.q("select email, other_emails from $people where full_name = 'Ann Lee'");
    assert_eq!(before.len(), 1, "{before:?}");
    assert_eq!(before[0]["email"], "ann@blocked.com");
    // A suppressed domain is never checked.
    e.pg("insert into public.outreach_platform_suppressions (value, source) values ('blocked.com', 'admin')", &[]);

    let calls = Arc::new(Mutex::new(Vec::<String>::new()));
    let c2 = calls.clone();
    let reacher: Reacher = Arc::new(move |email: &str| {
        c2.lock().unwrap().push(email.to_string());
        let status = match email {
            "ann.lee@annco.com" => "valid",
            "ann.lee@gmail.com" => "invalid",
            _ => "risky",
        };
        Ok(ReacherVerdict { email: email.to_string(), status: status.into() })
    });
    let deps = EnrichDeps {
        check_email: Some(Arc::new(|email: &str, _: &MxCache| Ok(EmailCheck::simple(email, "unknown")))),
        reacher: Some(reacher),
        domain_gap_ms: Some(0),
        progress_every_ms: Some(20),
        ..Default::default()
    };
    let id = start_enrich(&e, None, 0, false);
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": id }), &e.job_ctx()).unwrap();
    let j = job_row(&e, &id);
    assert_eq!(j["status"], "done", "{j}");
    let mut called = calls.lock().unwrap().clone();
    called.sort();
    assert_eq!(called, vec!["ann.lee@annco.com", "ann.lee@gmail.com", "bo@boco.com"]);
    assert_eq!((j["progress"]["processed"].clone(), j["progress"]["emails_checked"].clone()), (json!(2), json!(3)));
    assert_eq!((j["progress"]["valid"].clone(), j["progress"]["invalid"].clone(), j["progress"]["risky"].clone()), (json!(1), json!(1), json!(1)));

    // The verified address is the best one now; every other address stays, each with its own result.
    let a = e.q("select id, email, email_status, other_emails from $people where full_name = 'Ann Lee'");
    assert_eq!(a.len(), 1, "{a:?}");
    assert_eq!((a[0]["email"].clone(), a[0]["email_status"].clone()), (json!("ann.lee@annco.com"), json!("valid")));
    let mut others: Vec<String> = a[0]["other_emails"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
    others.sort();
    assert_eq!(others, vec!["ann.lee@gmail.com", "ann@blocked.com"]);
    let ann_id = a[0]["id"].as_i64().unwrap();
    let c = e.dir.model.connect().unwrap();
    let o = crate::directory::search::page_others(&c, &e.dir, &[ann_id]).unwrap();
    let st = &o.get(&ann_id).unwrap().statuses;
    assert_eq!(st.get("ann.lee@gmail.com").map(String::as_str), Some("invalid"));
    assert_eq!(st.get("ann@blocked.com").map(String::as_str), Some("unverified"));
    drop(c);
    assert_eq!(e.q("select email_status from $people where email = 'bo@boco.com'")[0]["email_status"], "risky");

    // A second run pays for nothing: every address was checked recently (or is suppressed).
    calls.lock().unwrap().clear();
    let again = start_enrich(&e, None, 0, false);
    run_enrich(&e.dir.model, &deps, &json!({ "directory_job_id": again }), &e.job_ctx()).unwrap();
    assert_eq!(job_row(&e, &again)["progress"]["processed"], 0);
    assert!(calls.lock().unwrap().is_empty());

    // Enrich now counts every address in its estimate and shows each address's result.
    let r = Run { e: &e, deps: EnrichNowDeps::new(deps.clone()) };
    let x = r.go(json!({ "person_ids": [ann_id], "dry_run": true }), OWNER);
    assert_eq!(x["result"]["estimate"]["emails"], json!({ "toCheck": 0, "fresh": 2, "skipped": 1 }), "{x}");
    assert_eq!(x["result"]["message"], "1 Directory record to update for the whole team · 2 emails checked recently.");
    let x = r.go(json!({ "person_ids": [ann_id], "dry_run": true, "force": true }), OWNER);
    assert_eq!(x["result"]["message"], "1 Directory record to update for the whole team · 2 emails to check.");
    let x = r.go(json!({ "person_ids": [ann_id], "force": true }), OWNER);
    assert_eq!(x["status"], "done", "{x}");
    assert!(texts(&x, ann_id).contains(&"2 emails checked: ann.lee@annco.com valid, ann.lee@gmail.com invalid".to_string()), "{x}");
    let item = x["result"]["items"][0]["emails"].clone();
    assert_eq!(item[0], json!({ "email": "ann.lee@annco.com", "status": "valid" }));
    assert!(item.as_array().unwrap().iter().any(|i| i["email"] == "ann@blocked.com" && i["skipped"] == "suppressed"));
    assert!(!calls.lock().unwrap().iter().any(|c| c == "ann@blocked.com"));
}

#[test]
fn which_addresses_a_run_checks() {
    let p = |v: Value| v.as_object().unwrap().clone();
    let ann = p(json!({ "email": "a@x.com", "other_emails": ["b@y.com", "A@X.com"], "emails": [{ "email": "c@z.com" }], "email_status": "unverified" }));
    assert_eq!(person_emails(&ann), vec!["a@x.com", "b@y.com", "c@z.com"]);
    let none = EmailSkips::default();
    assert_eq!(emails_to_check(&ann, &none, false), vec!["a@x.com", "b@y.com", "c@z.com"]);
    let skips = EmailSkips { suppressed: ["z.com".to_string()].into(), recent: ["b@y.com".to_string()].into(), ..Default::default() };
    assert_eq!(emails_to_check(&ann, &skips, false), vec!["a@x.com"]);
    // "Check again" pays for recent ones too, never for suppressed or erased ones.
    assert_eq!(emails_to_check(&ann, &skips, true), vec!["a@x.com", "b@y.com"]);
    let erased = EmailSkips { erased: ["a@x.com".to_string()].into(), ..Default::default() };
    assert_eq!(emails_to_check(&ann, &erased, true), vec!["b@y.com", "c@z.com"]);
    // The best address checked before (its email_status from Reacher) isn't checked again.
    let checked = p(json!({ "email": "a@x.com", "email_status": "valid", "prov": { "email_status": "reacher|1|1|0.98|" }, "other_emails": ["b@y.com"] }));
    assert!(best_email_checked(&checked));
    assert_eq!(emails_to_check(&checked, &none, false), vec!["b@y.com"]);
    assert_eq!(emails_line(3, 1), " · 3 emails to check (1 checked recently)");
    assert_eq!(emails_line(1, 0), " · 1 email to check");
    assert_eq!(emails_line(0, 0), "");
}

#[test]
fn enrich_finds_the_company_name_from_its_website() {
    use crate::directory::company_names::{Fetched, NameDeps};
    let Some((e, _g)) = env("enrich-now-company") else { return };
    allow_enrich_now_kind(&e);
    // The owner's report: the company is known only by the domain of a work email.
    e.import("Fixture set", &[person("ann@upmerch.com", json!({ "full_name": "Ann Upton", "country": "US" }))]);
    let ann = e.id_of("ann@upmerch.com");
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let a2 = asked.clone();
    let enrich = EnrichDeps { check_email: Some(Arc::new(|email: &str, _: &MxCache| Ok(EmailCheck::simple(email, "valid")))), ..Default::default() };
    let mut deps = EnrichNowDeps::new(enrich);
    deps.names = Some(NameDeps {
        fetch: Arc::new(move |d: &str| {
            a2.lock().unwrap().push(d.to_string());
            Fetched::Page(r#"<title>UpMerch | Custom merch</title><meta property="og:site_name" content="UpMerch">"#.into())
        }),
        caser: None,
        now: Arc::new(|| chrono::Utc::now().timestamp_millis()),
        gap: std::time::Duration::ZERO,
    });
    let r = Run { e: &e, deps };
    let x = r.go(json!({ "person_ids": [ann] }), OWNER);
    assert_eq!(x["status"], "done", "{x}");
    assert_eq!(texts(&x, ann).last().map(String::as_str), Some("Company name found: UpMerch"));
    assert_eq!(*asked.lock().unwrap(), vec!["upmerch.com".to_string()]);
    let co = e.q(&format!("select name from {} where key = 'd:upmerch.com'", e.dir.model.companies.sql()));
    assert_eq!(co[0]["name"], "UpMerch");
    // Again: the company has its name now, so nothing more is read or said about it.
    let x = r.go(json!({ "person_ids": [ann], "force": true }), OWNER);
    assert!(!texts(&x, ann).iter().any(|t| t.contains("Company name")), "{x}");
    assert_eq!(asked.lock().unwrap().len(), 1);
}

#[test]
fn enrich_finds_a_missing_email_from_the_companys_pattern() {
    let Some((e, _g)) = env("enrich-find-email") else { return };
    allow_enrich_now_kind(&e);
    let no_email = |name: &str, domain: &str, li: &str| {
        let mut p = person("", json!({ "full_name": name, "company_name": "Acme", "company_domain": domain, "country": "US", "linkedin_url": li }));
        p["email"] = Value::Null;
        p
    };
    e.import(
        "Pattern set",
        &[
            person("ann.lee@acme.io", json!({ "full_name": "Ann Lee", "company_name": "Acme", "company_domain": "acme.io", "country": "US" })),
            person("tom.ray@acme.io", json!({ "full_name": "Tom Ray", "company_name": "Acme", "company_domain": "acme.io", "country": "US" })),
            person("sam.fox@acme.io", json!({ "full_name": "Sam Fox", "company_name": "Acme", "company_domain": "acme.io", "country": "US" })),
            no_email("Jane Doe", "acme.io", "https://www.linkedin.com/in/jane-doe-acme"),
            no_email("Bob Gone", "acme.io", "https://www.linkedin.com/in/bob-gone-acme"),
            no_email("Zed Zu", "lonely.io", "https://www.linkedin.com/in/zed-zu-lonely"),
        ],
    );
    assert_eq!(e.dir.model.domain_emails("acme.io", 10).unwrap().len(), 3);
    let calls = Arc::new(Mutex::new(Vec::<String>::new()));
    let c2 = calls.clone();
    let reacher: Reacher = Arc::new(move |email: &str| {
        c2.lock().unwrap().push(email.to_string());
        Ok(ReacherVerdict { email: email.to_string(), status: if email == "jane.doe@acme.io" { "valid" } else { "invalid" }.into() })
    });
    let deps = EnrichDeps { check_email: Some(Arc::new(|email: &str, _: &MxCache| Ok(EmailCheck::simple(email, "unknown")))), reacher: Some(reacher), domain_gap_ms: Some(0), ..Default::default() };
    let r = Run { e: &e, deps: EnrichNowDeps::new(deps) };
    let id = |n: &str| e.q(&format!("select id from $people where full_name = '{n}'"))[0]["id"].as_i64().unwrap();
    let (jane, bob, zed) = (id("Jane Doe"), id("Bob Gone"), id("Zed Zu"));
    let x = r.go(json!({ "person_ids": [jane, bob, zed] }), OWNER);
    assert_eq!(x["status"], "done", "{x}");
    assert!(texts(&x, jane).contains(&"Email found: jane.doe@acme.io (from the company's pattern, first.last@acme.io; the mailbox exists)".to_string()), "{x}");
    assert!(texts(&x, bob).contains(&"No email found: bob.gone@acme.io doesn't exist".to_string()), "{x}");
    assert!(texts(&x, zed).contains(&"No email found: the Directory doesn't know enough addresses at lonely.io to tell its pattern".to_string()), "{x}");
    // Saved to the Directory record for the whole team, checked; the address that doesn't exist is never saved.
    let j = e.q(&format!("select email, email_status from $people where id = {jane}"));
    assert_eq!((j[0]["email"].clone(), j[0]["email_status"].clone()), (json!("jane.doe@acme.io"), json!("valid")));
    assert!(e.q(&format!("select email from $people where id = {bob}"))[0]["email"].is_null());
    let mut called = calls.lock().unwrap().clone();
    called.sort();
    assert_eq!(called, vec!["bob.gone@acme.io", "jane.doe@acme.io"]);
    let src = e.pg("select source, detail->>'pattern' as pattern from public.directory_changes where field = 'email' and value = 'jane.doe@acme.io'", &[]);
    assert_eq!(src, vec![json!({ "source": "pattern", "pattern": "first.last" }).as_object().unwrap().clone()]);
}
