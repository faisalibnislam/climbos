use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::*;
use crate::api::BoxFuture;
use crate::tasks::testkit::{workspace, Kit};

const NOW: f64 = 1_796_000_000_000.0;

fn post(title: &str, location: Option<&str>, text: Option<&str>) -> JobPostInput {
    JobPostInput { title: title.into(), location: location.map(str::to_string), text: text.map(str::to_string), url: "https://acme.test/careers".into(), source: "greenhouse".into(), ..Default::default() }
}

const LONG: &str = "We are migrating our ERP to SAP S/4HANA and moving our data to the cloud. You will own our Salesforce CRM and HubSpot. This is a hybrid role, 3 days a week in the office. Salary: $90,000 - $110,000 per year. We are building a new data platform for analytics.";

#[test]
fn rules_read_a_post_with_text() {
    let u = dedupe_posts(&[post("Senior Salesforce Administrator", Some("London, UK"), Some(LONG))]);
    let n = rule_needs(&u[0], None);
    assert_eq!(n.key, "senior salesforce administrator|london");
    let tools: Vec<&str> = n.tools.iter().map(|t| t.name.as_str()).collect();
    assert!(tools.contains(&"Salesforce") && tools.contains(&"HubSpot"), "{tools:?}");
    let ini: Vec<&str> = n.initiatives.iter().map(|i| i.what.as_str()).collect();
    assert!(ini.contains(&"an ERP project") && ini.contains(&"building a data team") && !ini.contains(&"building a new team"), "{ini:?}");
    assert_eq!(n.remote.as_ref().map(|r| r.value.as_str()), Some("hybrid"));
    assert_eq!(n.budget.as_ref().map(|b| b.value.as_str()), Some("Salary: $90,000"));
    assert_eq!(n.seniority.as_ref().map(|s| s.value.as_str()), Some("senior"));
    assert_eq!(n.location.as_deref(), Some("London, UK"));
    // A remote place, published pay and the department field.
    let mut p = post("Kassierer", Some("Remote - Germany"), Some("Work on site in our store."));
    p.department = Some("Buchhaltung".into());
    p.compensation = Some("  €40k ".into());
    let n = rule_needs(&dedupe_posts(&[p])[0], None);
    assert_eq!(n.remote, Some(Quoted { value: "remote".into(), quote: "Remote - Germany".into(), method: "rules".into() }));
    assert_eq!(n.budget.as_ref().map(|b| (b.value.as_str(), b.quote.as_str())), Some(("€40k", "€40k")));
    assert_eq!(n.department.as_ref().map(|d| d.value.as_str()), Some("finance"));
    // The employer's own product isn't a tool it buys.
    let n = rule_needs(&dedupe_posts(&[post("Salesforce Developer", None, None)])[0], Some("Salesforce"));
    assert!(n.tools.iter().all(|t| t.name != "Salesforce"));
}

#[test]
fn the_same_post_from_two_sources_is_one() {
    let mut a = post("Engineer (m/w/d)", Some("Berlin"), None);
    a.source = "website".into();
    let mut b = post("Engineer", Some("Berlin, Germany"), Some("Build things"));
    b.compensation = Some("€60k".into());
    let c = post("Engineer", Some("Munich"), None);
    let u = dedupe_posts(&[a, b, c]);
    assert_eq!(u.len(), 2);
    assert_eq!(u[0].sources, vec!["website", "greenhouse"]);
    assert_eq!(u[0].post.text.as_deref(), Some("Build things"));
    assert_eq!(u[0].post.compensation.as_deref(), Some("€60k"));
    assert_eq!(u[1].key, "engineer|munich");
    // Two long, different texts: two posts.
    let words = |w: &str| (0..40).map(|i| format!("{w}{i}")).collect::<Vec<_>>().join(" ");
    let u = dedupe_posts(&[post("Engineer", Some("Berlin"), Some(&words("alpha"))), post("Engineer", Some("Berlin"), Some(&words("beta")))]);
    assert_eq!(u.len(), 2);
}

#[test]
fn need_signals_cite_posts_and_pay() {
    let needs = rule_job_needs(&[post("Salesforce Admin", Some("Leeds"), Some("Pay: £40,000 - £50,000 per year.")), post("Sales Ops", Some("Leeds"), Some("You will run Salesforce reports."))], None);
    let s = need_signals(&needs, "2026-12-03T10:00:00.000Z", 5);
    let sf = s.iter().find(|s| s.detail["tool"] == json!("Salesforce")).unwrap();
    assert_eq!(sf.kind, "tool_change");
    assert_eq!(sf.title, "Hiring 2 roles mentioning Salesforce: CRM investment likely");
    assert_eq!(sf.detail["roles"], json!(2));
    assert_eq!(sf.detail["budgets"], json!(["£40,000 - £50,000 per year"]));
    assert_eq!(sf.dedupe_key.as_deref(), Some("job_need:tool:salesforce:2026-12"));
    assert_eq!(sf.strength, Some(0.55));
    assert_eq!(sf.source_url.as_deref(), Some("https://acme.test/careers"));
}

#[test]
fn job_posts_use_the_board_when_a_role_has_no_page() {
    let jobs = vec![Job { title: "Chef".into(), url: Some("https://x.test/1".into()), ..Default::default() }, Job { title: "Host".into(), department: Some("Front".into()), text: Some("Greet".into()), ..Default::default() }];
    let p = job_posts(&jobs, "lever", "https://jobs.lever.co/acme");
    assert_eq!(p[0].url, "https://x.test/1");
    assert_eq!((p[1].url.as_str(), p[1].source.as_str(), p[1].text.as_deref(), p[1].department.as_deref()), ("https://jobs.lever.co/acme", "lever", Some("Greet"), Some("Front")));
}

// ---------------------------------------------------------------- politeMap

fn recorder() -> (crate::tasks::intel::sources::Sleep, Arc<Mutex<Vec<String>>>) {
    let log = Arc::new(Mutex::new(Vec::new()));
    let l = log.clone();
    let sleep: crate::tasks::intel::sources::Sleep = Arc::new(move |ms| {
        l.lock().unwrap().push(format!("sleep {ms}"));
        Box::pin(async {})
    });
    (sleep, log)
}

#[test]
fn polite_map_keeps_order_serialises_keys_and_gaps() {
    let (sleep, log) = recorder();
    let items = vec!["a.test/1", "B.test/1", "a.test/2", "c.test/1", "b.test/2", "a.test/3"];
    let l = log.clone();
    let out = tauri::async_runtime::block_on(polite_map(
        &items,
        |i: &&str| {
            let l = l.clone();
            let i = i.to_string();
            async move {
                l.lock().unwrap().push(format!("run {i}"));
                tokio::task::yield_now().await;
                if i == "c.test/1" {
                    Err("broken".to_string())
                } else {
                    Ok(i.len())
                }
            }
        },
        PoliteOptions { concurrency: 2, key_of: |i: &&str| i.split('/').next().unwrap().to_string(), gap_ms: 2_000, sleep: Some(sleep), should_stop: || false },
    ));
    assert_eq!(out, vec![PoliteResult::Ok(8), PoliteResult::Ok(8), PoliteResult::Ok(8), PoliteResult::Err("broken".into()), PoliteResult::Ok(8), PoliteResult::Ok(8)]);
    let log = log.lock().unwrap().clone();
    // Each key's jobs run in order with a gap before each but the first.
    let pos = |s: &str| log.iter().position(|x| x == s).unwrap();
    assert!(pos("run a.test/1") < pos("run a.test/2") && pos("run a.test/2") < pos("run a.test/3"));
    assert!(pos("run B.test/1") < pos("run b.test/2"));
    assert_eq!(log.iter().filter(|x| x.starts_with("sleep")).count(), 3);
    assert_eq!(log[0], "run a.test/1");
    assert_eq!(log[1], "run B.test/1");
}

#[test]
fn polite_map_stops_and_skips_the_rest() {
    let (sleep, _) = recorder();
    let ran = Arc::new(Mutex::new(0usize));
    let r = ran.clone();
    let items: Vec<u32> = (0..5).collect();
    let out = tauri::async_runtime::block_on(polite_map(
        &items,
        |i: &u32| {
            *r.lock().unwrap() += 1;
            let i = *i;
            async move { Ok::<u32, String>(i * 10) }
        },
        PoliteOptions { concurrency: 1, key_of: |i: &u32| i.to_string(), gap_ms: 0, sleep: Some(sleep), should_stop: || *ran.lock().unwrap() >= 2 },
    ));
    assert_eq!(out, vec![PoliteResult::Ok(0), PoliteResult::Ok(10), PoliteResult::Skipped, PoliteResult::Skipped, PoliteResult::Skipped]);
    // No items: nothing runs.
    let none: Vec<PoliteResult<u32>> = tauri::async_runtime::block_on(polite_map(&Vec::<u32>::new(), |_: &u32| async { Ok(1) }, PoliteOptions { concurrency: 3, key_of: |_: &u32| String::new(), gap_ms: 0, sleep: None, should_stop: || false }));
    assert!(none.is_empty());
}

// ---------------------------------------------------------------- the models

struct FakeModels {
    llm: Option<Value>,
    asked: Mutex<Vec<String>>,
}

impl NeedsModels for FakeModels {
    fn embed_model(&self) -> Option<String> {
        Some(format!("fake-{:p}", self))
    }
    fn has_llm(&self) -> bool {
        self.llm.is_some()
    }
    fn embed(&self, texts: Vec<String>) -> BoxFuture<Option<Vec<Vec<f64>>>> {
        self.asked.lock().unwrap().extend(texts.iter().cloned());
        // "Chef" and "Kitchen wizard" point the same way; everything else elsewhere.
        let v = texts.iter().map(|t| if t == "query: Chef" || t == "query: Kitchen wizard" { vec![1.0, 0.0] } else { vec![0.0, 1.0] }).collect();
        Box::pin(async move { Some(v) })
    }
    fn generate_json(&self, _prompt: String, _schema: Value, _system: String, _max: u32) -> BoxFuture<Option<Value>> {
        let a = self.llm.clone();
        Box::pin(async move { a })
    }
}

struct Provider(Arc<FakeModels>, NeedsSteps);

impl NeedsProvider for Provider {
    fn needs(&self) -> BoxFuture<Option<(Arc<dyn NeedsModels>, NeedsSteps)>> {
        let m: Arc<dyn NeedsModels> = self.0.clone();
        let s = self.1;
        Box::pin(async move { Some((m, s)) })
    }
}

const KITCHEN: &str = "Our restaurant group is growing fast across the north of England and beyond. We are opening a new central kitchen in Leeds next spring to serve all our sites. You will plan menus, train cooks and keep the kitchen running smoothly every single day.";

#[test]
fn models_place_titles_and_read_initiatives() {
    let answer = json!({ "initiatives": [
        { "what": "Opening a new  central kitchen", "area": "operations", "quote": "We are opening a new central kitchen in Leeds next spring" },
        { "what": "manage the kitchen team", "area": "operations", "quote": "You will plan menus, train cooks and keep the kitchen running" },
        { "what": "invented", "area": "operations", "quote": "words that are not in the post at all" },
        { "what": "x", "area": "finance", "quote": "We are opening a new central kitchen in Leeds next spring" },
    ] });
    let m = FakeModels { llm: Some(answer), asked: Mutex::new(vec![]) };
    let posts = vec![post("Kitchen wizard", Some("Leeds"), Some(KITCHEN)), post("Software Engineer", Some("Leeds"), None)];
    let out = tauri::async_runtime::block_on(extract_job_needs(&posts, Some((&m, NeedsSteps { e5: true, qwen: true })), &|| false, None)).unwrap();
    assert_eq!(out[0].department, Some(Quoted { value: "operations".into(), quote: "Kitchen wizard".into(), method: "e5".into() }));
    assert_eq!(out[1].department.as_ref().map(|d| (d.value.as_str(), d.method.as_str())), Some(("engineering", "rules")));
    let qwen: Vec<&Initiative> = out[0].initiatives.iter().filter(|i| i.method == "qwen").collect();
    assert_eq!(qwen.len(), 1);
    assert_eq!(qwen[0].what, "opening a new central kitchen");
    assert_eq!(qwen[0].quote, "We are opening a new central kitchen in Leeds next spring to serve all our sites.");
    // Only the title the rules couldn't place was asked (the labels once, then the title).
    assert!(m.asked.lock().unwrap().contains(&"query: Kitchen wizard".to_string()));
    assert_eq!(m.asked.lock().unwrap().len(), labelled_titles().len() + 1);
    // Steps off: the rules only.
    let out = tauri::async_runtime::block_on(extract_job_needs(&posts, Some((&m, NeedsSteps::default())), &|| false, None)).unwrap();
    assert!(out[0].department.as_ref().is_none_or(|d| d.method == "rules"));
    assert!(out[0].initiatives.iter().all(|i| i.method == "rules"));
    assert!(labelled_titles().len() > 2_500);
}

// ---------------------------------------------------------------- the database

#[test]
fn needs_are_written_reused_and_queued() {
    let Some(kit) = Kit::start() else { return };
    tauri::async_runtime::block_on(async {
        let (ws, _user) = workspace(&kit, "needs").await;
        let co = kit.owner("insert into public.companies (workspace_id, name, website, domain) values ($1::uuid, 'Acme', 'https://acme.test', 'acme.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        let t = NeedsTarget { workspace_id: ws.clone(), company_id: co.clone(), website: Some("https://acme.test".into()), domain: Some("acme.test".into()), name: None };
        let posts = vec![post("Salesforce Admin", Some("Leeds"), Some("Pay: £40,000 - £50,000 per year.")), post("Sales Ops", Some("Leeds"), Some("You will run Salesforce reports."))];

        // Without models: the rules.
        let db = kit.db();
        let first = prepare_job_needs(&db, &t, &posts, None, &|| false, NOW).await.unwrap();
        assert_eq!((first.reused, first.read, first.needs.len()), (0, 2, 2));
        let at = "2026-12-03T10:00:00.000Z";
        let mut q = db.as_service().await.unwrap();
        let added = write_job_needs(&q, &t, &first.needs, &HashSet::new(), Some(at)).await.unwrap();
        q.commit().await.unwrap();
        assert_eq!(added.iter().map(|s| s.dedupe_key.clone().unwrap()).collect::<Vec<_>>(), vec!["job_need:tool:salesforce:2026-12"]);
        let facts = kit.owner("select fact_key, value, source, verification, confidence from public.public_facts where kind = 'job_needs' order by fact_key", &[]).await;
        assert_eq!(facts.len(), 2);
        assert_eq!(facts[0]["fact_key"], json!("sales ops|leeds"));
        assert_eq!((facts[0]["source"].clone(), facts[0]["verification"].clone()), (json!("greenhouse"), json!("inferred")));
        assert_eq!(JobNeeds::from_json(&facts[1]["value"]).unwrap(), first.needs[0]);
        let signals = kit.owner("select kind, source, title from public.company_signals where company_id = $1::uuid", &[json!(co)]).await;
        assert_eq!(signals, vec![json!({ "kind": "tool_change", "source": "job_needs", "title": "Hiring 2 roles mentioning Salesforce: CRM investment likely" })]);
        // The same again: no signal twice; a kind turned off isn't written.
        let mut q = db.as_service().await.unwrap();
        assert!(write_job_needs(&q, &t, &first.needs, &HashSet::new(), Some(at)).await.unwrap().is_empty());
        assert!(write_job_needs(&q, &t, &[], &HashSet::new(), Some(at)).await.unwrap().is_empty());
        q.commit().await.unwrap();

        // Fresh facts are reused (with a fake model that would otherwise read them).
        let m = Arc::new(FakeModels { llm: None, asked: Mutex::new(vec![]) });
        let provider = Provider(m.clone(), NeedsSteps { e5: true, qwen: false });
        let fact_time = kit.owner("select (extract(epoch from observed_at) * 1000)::float8 as at from public.public_facts where kind = 'job_needs' limit 1", &[]).await[0]["at"].as_f64().unwrap();
        let mut more = posts.clone();
        more.push(post("Kitchen wizard", Some("Leeds"), None));
        let again = prepare_job_needs(&db, &t, &more, Some(&provider), &|| false, fact_time + 3_600_000.0).await.unwrap();
        assert_eq!((again.reused, again.read), (2, 1));
        assert_eq!(again.needs[2].department.as_ref().map(|d| d.method.as_str()), Some("e5"));
        // A week later they're read again.
        let later = prepare_job_needs(&db, &t, &posts, None, &|| false, fact_time + 8.0 * 86_400_000.0).await.unwrap();
        assert_eq!((later.reused, later.read), (0, 2));

        // queueProfile: one background run, a second company joins it, a waiting company isn't queued twice.
        let co2 = kit.owner("insert into public.companies (workspace_id, name, website) values ($1::uuid, 'Beta', 'https://beta.test') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        let nosite = kit.owner("insert into public.companies (workspace_id, name) values ($1::uuid, 'Gamma') returning id::text", &[json!(ws)]).await[0]["id"].as_str().unwrap().to_string();
        let mut q = db.as_service().await.unwrap();
        let id = queue_profile(&q, &ws, &co, false, NOW).await.unwrap().expect("queued");
        assert_eq!(queue_profile(&q, &ws, &co, false, NOW).await.unwrap(), None);
        assert_eq!(queue_profile(&q, &ws, &co2, false, NOW).await.unwrap(), Some(id.clone()));
        assert_eq!(queue_profile(&q, &ws, &nosite, false, NOW).await.unwrap(), None);
        q.commit().await.unwrap();
        let reqs = kit.owner("select id::text, kind, payload, requested_by from public.job_requests where workspace_id = $1::uuid and kind = 'company_profile'", &[json!(ws)]).await;
        assert_eq!(reqs.len(), 1);
        assert_eq!(reqs[0]["payload"], json!({ "company_ids": [co, co2], "trigger": "background" }));
        assert_eq!(reqs[0]["requested_by"], Value::Null);
        // A fresh profile isn't queued (unless forced).
        let fresh = json!({ "version": PROFILE_VERSION, "at": crate::tasks::js::iso(NOW - 86_400_000.0) });
        kit.owner("update public.companies set profile = $2::jsonb where id = $1::uuid", &[json!(co2), json!(fresh.to_string())]).await;
        kit.owner("update public.job_requests set status = 'done' where workspace_id = $1::uuid", &[json!(ws)]).await;
        let mut q = db.as_service().await.unwrap();
        assert_eq!(queue_profile(&q, &ws, &co2, false, NOW).await.unwrap(), None);
        assert!(queue_profile(&q, &ws, &co2, true, NOW).await.unwrap().is_some());
        q.commit().await.unwrap();
    });
}

#[test]
fn profile_freshness() {
    let p = json!({ "version": PROFILE_VERSION, "at": "2026-11-20T00:00:00.000Z" });
    let at = date_parse("2026-11-20T00:00:00.000Z").unwrap();
    assert!(profile_fresh(&p, at + 29.0 * 86_400_000.0, 30.0));
    assert!(!profile_fresh(&p, at + 30.0 * 86_400_000.0, 30.0));
    assert!(!profile_fresh(&json!({ "version": "profile:v0", "at": "2026-11-20T00:00:00.000Z" }), at, 30.0));
    assert!(!profile_fresh(&Value::Null, at, 30.0));
}
