//! Local AI for duplicates with fake models (no network, no model files): the quality gate picks the smallest Qwen
//! that passes, the hooks follow the switch and the gate, the pair check runs as its own job while the Mac is idle and
//! plugged in, stays within the review band, shows its verdict on the duplicate card, and pauses when the Mac is used.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use climbos_directory::aiclean::models::Entity;
use climbos_directory::local::dup_ai::{pair_case, pair_prompt, title_text, Verdict, NAME_CASES, PAIR_CASES, TITLE_CASES};
use climbos_directory::local::matching::{match_hooks, ASSIST_PAUSED, AUTO_MERGE};

use super::gate::{self, PartResult};
use super::*;
use crate::directory::rpc_testkit::{caller, env, person, Env, EDITOR};

// ------------------------------------------------------------------------------------------------ fake models

struct Fake {
    installed: Installed,
    /// Every title of the labelled cases to its "meaning" (same titles share one).
    meaning: HashMap<String, usize>,
    /// Labelled pair prompts to the right verdict.
    answers: HashMap<String, Verdict>,
    calls: AtomicUsize,
    /// When set, the Mac is "used" as soon as a pair is answered.
    busy_after_answer: Option<Arc<AtomicBool>>,
}

fn llm(name: &str, label: &str, bytes: u64) -> Llm {
    Llm { name: name.into(), label: label.into(), bytes, version: "abcdef12".into() }
}

impl Fake {
    fn new(llms: Vec<Llm>, busy_after_answer: Option<Arc<AtomicBool>>) -> Arc<Fake> {
        let mut meaning = HashMap::new();
        for (i, c) in TITLE_CASES.iter().enumerate() {
            meaning.insert(title_text(c.a), i);
            meaning.insert(title_text(c.b), if c.same { i } else { i + 100 });
        }
        let answers = (0..PAIR_CASES.len()).map(|i| (pair_prompt(&pair_case(i)), PAIR_CASES[i].want)).collect();
        Arc::new(Fake { installed: Installed { embed: Some("614241f0".into()), people: Some("6ddaeb90".into()), llms }, meaning, answers, calls: AtomicUsize::new(0), busy_after_answer })
    }
}

impl DupModels for Fake {
    fn installed(&self) -> Installed {
        self.installed.clone()
    }

    fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        Ok(texts
            .iter()
            .map(|t| {
                let k = *self.meaning.get(t).unwrap_or(&(t.len() % 50 + 200));
                let mut v = vec![0.0f32; 300];
                v[k] = 1.0;
                v
            })
            .collect())
    }

    fn people(&self, text: &str) -> Result<Vec<Entity>, String> {
        let person = NAME_CASES.iter().find(|c| c.name == text).map_or(text.split(' ').count() == 2, |c| c.person);
        Ok(if person { vec![Entity { text: text.into(), label: "person".into(), score: 0.9, start: 0, end: text.len() }] } else { vec![] })
    }

    fn generate_json(&self, llm: &str, prompt: &str, _schema: &Value, _system: &str, _max: usize) -> Result<Option<Value>, String> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        // The small model calls everything the same; the big one gets the labelled pairs right and calls others the same.
        let v = if llm == "qwen-small" { Verdict::Same } else { self.answers.get(prompt).copied().unwrap_or(Verdict::Same) };
        if let Some(b) = &self.busy_after_answer {
            b.store(false, Ordering::SeqCst);
        }
        Ok(Some(json!({ "verdict": v.as_str(), "reason": if v == Verdict::Same { "Same name, company and job title" } else { "Different roles in different cities" } })))
    }
}

/// Puts the provider back to none when a test ends (other tests set hooks of their own).
struct Reset;

impl Drop for Reset {
    fn drop(&mut self) {
        set_provider(None);
    }
}

fn idle_flag() -> (Arc<AtomicBool>, Ready) {
    let idle = Arc::new(AtomicBool::new(true));
    let i2 = idle.clone();
    (idle, Arc::new(move || if i2.load(Ordering::SeqCst) { Ok(()) } else { Err("Waits until the Mac has been idle for a few minutes".into()) }))
}

fn run_job(e: &Env, id: &str) -> (String, String) {
    job::run(&e.dir.pg, &e.dir.model, &json!({ "directory_job_id": id }), &e.job_ctx(), Duration::from_millis(20)).unwrap();
    let row = e.pg_one("select status, result from public.directory_jobs where id = $1::uuid", &[json!(id)]);
    (row["status"].as_str().unwrap_or_default().to_string(), row["result"]["detail"].as_str().unwrap_or_default().to_string())
}

// ------------------------------------------------------------------------------------------------ without a database

#[test]
fn model_work_waits_for_an_idle_plugged_in_mac() {
    let r = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    assert!(idle_and_plugged(&r(&[]), None).is_ok());
    // Network and team-compute reasons don't matter to local AI.
    assert!(idle_and_plugged(&r(&["metered", "offline", "paused"]), None).is_ok());
    assert_eq!(idle_and_plugged(&r(&["in_use"]), None).unwrap_err(), "Waits until the Mac has been idle for a few minutes");
    assert_eq!(idle_and_plugged(&r(&["settling", "on_battery"]), None).unwrap_err(), "Waits for the Mac to be plugged in");
    assert!(idle_and_plugged(&r(&["hot"]), None).is_err() && idle_and_plugged(&r(&["low_power"]), None).is_err());
    assert_eq!(idle_and_plugged(&r(&[]), Some("The Mac is short of memory: model work waits.".into())).unwrap_err(), "The Mac is short of memory: model work waits.");
}

#[test]
fn each_part_runs_only_once_its_gate_passed_for_the_models_installed_now() {
    let installed = Installed { embed: Some("e1".into()), people: Some("g1".into()), llms: vec![llm("qwen-small", "Qwen S", 1), llm("qwen-big", "Qwen B", 2)] };
    let pass = |part: &str, model: Option<&str>| PartResult { passed: true, model: model.map(str::to_string), versions: gate::versions_of(part, &installed), ..Default::default() };
    let mut gates = HashMap::new();
    assert_eq!(plan(true, &installed, &gates, true), Active { groups: true, ..Default::default() }, "nothing checked yet: company groups only");
    gates.insert("titles".to_string(), pass("titles", Some("e5-small")));
    gates.insert("names".to_string(), PartResult { passed: false, ..pass("names", None) });
    gates.insert("pairs".to_string(), pass("pairs", Some("qwen-big")));
    assert_eq!(plan(true, &installed, &gates, false), Active { titles: true, names: false, pairs: Some("qwen-big".into()), groups: false });
    assert_eq!(plan(false, &installed, &gates, true), Active::default(), "switched off: nothing");
    // A new e5 version is checked again before it's used; a chosen model that's gone isn't used.
    let newer = Installed { embed: Some("e2".into()), llms: vec![llm("qwen-small", "Qwen S", 1)], ..installed.clone() };
    let a = plan(true, &newer, &gates, false);
    assert!(!a.titles && a.pairs.is_none());
    assert_eq!(gate::stale_parts(&newer, &gates), vec!["titles", "pairs"]);
    assert_eq!(gate::time_text(0.04), "about 40 ms");
    assert_eq!(gate::time_text(3.21), "about 3.2 s");
}

#[test]
fn the_gate_picks_the_smallest_qwen_that_passes() {
    let fake = Fake::new(vec![llm("qwen-small", "Qwen S", 1), llm("qwen-big", "Qwen B", 2)], None);
    let said: Mutex<Vec<(String, Option<String>)>> = Mutex::new(vec![]);
    let say = |w: &str, slow: Option<&str>, _share: f64| said.lock().unwrap().push((w.to_string(), slow.map(str::to_string)));
    let t = gate::run_titles(fake.as_ref(), &say, &|| false).unwrap();
    assert!(t.passed, "{}", t.why);
    let n = gate::run_names(fake.as_ref(), &say, &|| false).unwrap();
    assert!(n.passed, "{}", n.why);
    let (model, score, tried) = gate::run_pairs(fake.as_ref(), &fake.installed.llms, &say, &|| false).unwrap();
    assert_eq!(model.as_deref(), Some("qwen-big"));
    assert!(score.unwrap().passed);
    assert_eq!(tried.len(), 2);
    assert_eq!(tried[0]["passed"], json!(false));
    assert_eq!(tried[0]["stopped_early"], json!(true), "the small model stops at its first harmful answer");
    // The bar always says what's happening, and what's slow once it knows.
    {
        let said = said.lock().unwrap();
        assert!(said.iter().any(|(w, _)| w.starts_with("Qwen B on labelled duplicate pairs: 3 of 12")), "{said:?}");
        assert!(said.iter().any(|(_, s)| s.as_deref().is_some_and(|s| s.starts_with("Qwen B reads both records: about"))));
    }
    // Stopped part way: no result.
    assert!(gate::run_pairs(fake.as_ref(), &fake.installed.llms, &say, &|| true).is_none());
    // No model passes: none chosen.
    let only_small = Fake::new(vec![llm("qwen-small", "Qwen S", 1)], None);
    let (model, _, _) = gate::run_pairs(only_small.as_ref(), &only_small.installed.llms, &say, &|| false).unwrap();
    assert!(model.is_none());
}

// ------------------------------------------------------------------------------------------------ with the Directory

fn at(name: &str, title: &str) -> Value {
    json!({ "full_name": name, "title": title, "company_name": "Pair", "company_domain": "pair.com", "country": "US" })
}

#[test]
fn local_ai_checks_pairs_as_its_own_phase_and_shows_the_verdict() {
    let Some((e, _g)) = env("dup-ai") else { return };
    let _reset = Reset;
    let fake = Fake::new(vec![llm("qwen-small", "Qwen S", 1), llm("qwen-big", "Qwen B", 2)], None);
    let (idle, ready) = idle_flag();
    let p = Provider::new(e.dir.pg.clone(), fake.clone(), ready.clone(), None, e.root().join("dup-ai"));
    set_provider(Some(p.clone()));
    // Nothing checked yet: no model hook is set, and the pair check isn't run inside an import.
    assert!(match_hooks().pair_assist.is_none() && match_hooks().title_similarity.is_none());
    assert!(!assist_inline());
    e.import("Pairs", &[person("kim.lo@pair.com", at("Kim Lo", "Product Designer")), person("klo@pair.com", at("Kim Lo", "Product Designer"))]);
    let c = e.ok("climbos_directory_candidates", json!({}))["candidates"][0].clone();
    assert_eq!(c["pct"], json!(93), "{c}");
    assert_eq!(c["assist"], Value::Null, "the import left it to the local-AI phase");
    assert_eq!(fake.calls.load(Ordering::SeqCst), 0);

    // The scheduler queues the job while the Mac is idle; it runs the quality checks first, then the pair check.
    let id = job::queue_if_due(&p).unwrap().expect("queued");
    assert!(job::queue_if_due(&p).unwrap().is_none(), "one at a time");
    let (status, detail) = run_job(&e, &id);
    assert_eq!(status, "done");
    assert!(detail.starts_with("Quality check run for titles, names, pairs; local AI looked at 1 pair"), "{detail}");
    let gates = gate::load(&e.dir.pg);
    assert_eq!(gates["pairs"].model.as_deref(), Some("qwen-big"));
    assert!(gates["pairs"].why.starts_with("Qwen B passed: 12 of 12 pairs right"), "{}", gates["pairs"].why);
    assert_eq!(gates["pairs"].tried.as_array().map(Vec::len), Some(2));
    assert_eq!(active(), Active { titles: true, names: true, pairs: Some("qwen-big".into()), groups: false });

    // The verdict and its reason on the duplicate card; the score moved within the band only, nothing merged.
    let c = e.ok("climbos_directory_candidates", json!({}))["candidates"][0].clone();
    assert_eq!(c["assist"]["verdict"], json!("same"), "{c}");
    assert_eq!(c["assist"]["explanation"], json!("Same name, company and job title"));
    assert_eq!(c["pct"], json!(94));
    assert!(c["score"].as_f64().unwrap() < AUTO_MERGE);
    assert_eq!(c["reasons"], json!(["Same job title", "Same name at the same company"]), "the verdict isn't a rule's reason");
    assert_eq!(e.q("select count(*)::int as n from $people")[0]["n"], json!(2), "never merged");

    // The Admin view.
    let v = e.ok("climbos_directory_dup_ai", json!({}));
    assert_eq!(v["on"], json!(true));
    assert_eq!(v["active"]["pairs"], json!("Qwen B"));
    assert_eq!((v["parts"]["pairs"]["passed"].clone(), v["parts"]["pairs"]["current"].clone()), (json!(true), json!(true)));
    assert_eq!((v["pairs"]["looked"].clone(), v["pairs"]["same"].clone(), v["pairs"]["open"].clone()), (json!(1), json!(1), json!(0)));
    assert_eq!(v["waiting"], Value::Null);
    assert_eq!(v["job"]["status"], json!("done"));
    // Nothing left to do: nothing queued.
    assert!(job::queue_if_due(&p).unwrap().is_none());

    // New pairs while the Mac is in use: no job; the view says why it waits.
    e.import(
        "More",
        &[
            person("ann.ward@pair.com", at("Ann Ward", "Engineer")),
            person("award@pair.com", at("Ann Ward", "Engineer")),
            person("tom.lake@pair.com", at("Tom Lake", "Buyer")),
            person("tlake@pair.com", at("Tom Lake", "Buyer")),
        ],
    );
    idle.store(false, Ordering::SeqCst);
    assert!(job::queue_if_due(&p).unwrap().is_none());
    let v = e.ok("climbos_directory_dup_ai", json!({}));
    assert_eq!(v["waiting"], json!("Waits until the Mac has been idle for a few minutes"));
    assert_eq!(v["pairs"]["open"], json!(2));
    // Idle again: the pair check carries on, and stops as soon as the Mac is used (after one pair here); the pair it
    // didn't reach waits for the next run.
    idle.store(true, Ordering::SeqCst);
    let busy = Fake::new(fake.installed.llms.clone(), Some(idle.clone()));
    let p2 = Provider::new(e.dir.pg.clone(), busy, ready, None, e.root().join("dup-ai"));
    set_provider(Some(p2.clone()));
    let id = job::queue_if_due(&p2).unwrap().expect("queued once idle");
    let (status, detail) = run_job(&e, &id);
    assert_eq!(status, "done");
    assert!(detail.starts_with("Local AI looked at 1 pair; 1 still waiting. Paused: Waits until the Mac has been idle"), "{detail}");
    assert_eq!(e.ok("climbos_directory_dup_ai", json!({}))["pairs"]["open"], json!(1));
    idle.store(true, Ordering::SeqCst);
    set_provider(Some(p.clone()));
    let id = job::queue_if_due(&p).unwrap().expect("queued again");
    let (_, detail) = run_job(&e, &id);
    assert!(detail.starts_with("Local AI looked at 1 pair."), "{detail}");
    assert_eq!(e.ok("climbos_directory_dup_ai", json!({}))["pairs"]["open"], json!(0));

    // Switched off by an Admin: every hook goes; an Editor can't switch it.
    assert_eq!(e.rpc("climbos_directory_dup_ai_set", json!({ "on": false }), &caller(EDITOR)).0, 403);
    let v = e.ok("climbos_directory_dup_ai_set", json!({ "on": false }));
    assert_eq!(v["on"], json!(false));
    let h = match_hooks();
    assert!(h.pair_assist.is_none() && h.title_similarity.is_none() && h.junk_name.is_none() && h.company_groups.is_none());
    assert!(job::queue_if_due(&p).unwrap().is_none());
}

#[test]
fn title_and_name_checks_answer_while_busy_pair_check_waits_and_company_groups_join_cleaned_names() {
    let Some((e, _g)) = env("dup-ai-hooks") else { return };
    let _reset = Reset;
    let (idle, ready) = idle_flag();
    e.import(
        "Groups",
        &[
            person("david.quinn@avenir.ie", json!({ "full_name": "David Quinn", "company_name": "Avenir", "company_domain": "avenir.ie", "city": "Dublin", "country": "IE" })),
            person("dq@gmail.com", json!({ "full_name": "David Quinn", "company_name": "Ave1", "city": "Dublin", "country": "IE" })),
        ],
    );
    // A company overlay as the AI clean-up writes it: Ave1 (no domain, in Dublin) cleaned to Avenir.
    let overlay = e.root().join("company-overlay.parquet");
    let c = e.dir.model.connect().unwrap();
    c.run(&format!(
        "copy (select aic_key('@Dublin|IE|Ave1') as key, 'Avenir' as name union all select aic_key('avenir.ie|Avenir'), 'Avenir') to {} (format parquet)",
        lit_path(&overlay)
    ))
    .unwrap();
    let (people, ov) = (e.dir.store.visible_sql(), format!("(select * from read_parquet({}))", lit_path(&overlay)));
    let companies: CompanySource = Arc::new(move || Some((people.clone(), ov.clone(), 1)));
    let p = Provider::new(e.dir.pg.clone(), Fake::new(vec![], None), ready, Some(companies), e.root().join("dup-ai"));
    let rel = p.company_groups(&c).unwrap().expect("groups");
    let rows = c.rows(&format!("select variant, canonical from {rel} order by 1"), &[]).unwrap();
    let pairs: Vec<(String, String)> = rows.iter().map(|r| (r["variant"].as_str().unwrap_or_default().to_string(), r["canonical"].as_str().unwrap_or_default().to_string())).collect();
    let avenir = pairs.iter().find(|(v, _)| v == "avenir.ie").map(|x| x.1.clone()).expect("the domain");
    assert!(pairs.iter().any(|(v, c)| v != "avenir.ie" && v != c && *c == avenir), "Ave1's key joins the same canonical: {pairs:?}");
    assert_eq!(p.company_groups(&c).unwrap(), Some(rel), "written once per overlay and version");
    drop(c);

    assert_eq!(p.title_similarity("VP Sales", "Vice President of Sales").map(|s| s >= 0.9), Some(true));
    assert_eq!(p.title_similarity("Account Executive", "Software Engineer").map(|s| s >= 0.9), Some(false));
    assert_eq!(p.looks_like_person("Sales Team"), Some(false));
    assert_eq!(p.looks_like_person("Deb Spence"), Some(true));
    idle.store(false, Ordering::SeqCst);
    // Owner, 2026-12-03: the light checks keep answering while the Mac is in use; only the Qwen pair check waits.
    assert_eq!(p.title_similarity("CTO", "Chief Technology Officer").map(|s| s >= 0.9), Some(true), "busy: e5 still answers");
    assert_eq!(p.looks_like_person("Noreen Jennings"), Some(true), "busy: GLiNER still answers");
    assert_eq!(p.check_pairs("qwen-big", &[pair_case(0)]).unwrap_err(), ASSIST_PAUSED);
}

#[test]
fn light_checks_run_while_the_mac_is_in_use() {
    use super::light_ok;
    let r = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    assert!(light_ok(&r(&["in_use", "on_battery", "settling"]), None).is_ok());
    assert!(light_ok(&r(&["low_power"]), None).is_err());
    assert!(light_ok(&r(&["hot"]), None).is_err());
    assert!(light_ok(&[], Some("Paused in Admin › Local AI models".into())).is_err());
}
