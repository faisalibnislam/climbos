//! The one-time re-check with the duplicate rules of 2026-12-03 end to end: pending pairs an older climbOS stored are
//! re-scored and dropped when they no longer qualify ("Not the same" kept), past automatic merges the rules wouldn't
//! make go on "Merges to check", and staff keep or undo them through the merge undo.

use serde_json::{json, Value};

use super::super::merged::ChangeInput;
use super::super::rpc_testkit::{caller, env, person, Env, EDITOR, OWNER};
use super::*;

fn at(name: &str, company: Option<&str>, domain: &str, more: Value) -> Value {
    let mut o = json!({ "full_name": name, "company_name": company, "company_domain": domain, "country": "US" }).as_object().cloned().unwrap();
    o.extend(more.as_object().cloned().unwrap_or_default());
    Value::Object(o)
}

/// A pair as an older climbOS stored it (open, or decided).
fn old_pair(e: &Env, a: &str, b: &str, score: f64, reasons: &[&str], status: &str) -> String {
    e.pg_one(
        "insert into public.directory_match_candidates (record_type, a_key, b_key, a_id, b_id, score, reasons, status)
         values ('person', $1, $2, $3, $4, $5, $6::jsonb, $7)
         on conflict (record_type, a_key, b_key) do update set status = excluded.status, score = excluded.score, reasons = excluded.reasons returning id::text as id",
        &[json!(format!("e:{a}")), json!(format!("e:{b}")), json!(e.id_of(a)), json!(e.id_of(b)), json!(score), json!(json!(reasons).to_string()), json!(status)],
    )["id"]
        .as_str()
        .unwrap()
        .to_string()
}

fn still_there(e: &Env, id: &str) -> bool {
    !e.pg("select 1 from public.directory_match_candidates where id = $1", &[json!(id)]).is_empty()
}

#[test]
fn recheck_drops_old_pairs_and_lists_merges_to_check() {
    let Some((e, _g)) = env("recheck") else { return };
    let p = |email: &str, v: Value| person(email, v);
    e.import(
        "Old",
        &[
            p("deb.spence@telus.net", at("Deb Spence", None, "telus.net", json!({}))),
            p("dspence@telus.net", at("Deb Spence", None, "telus.net", json!({}))),
            p("kim.lo@pair.com", at("Kim Lo", Some("Pair"), "pair.com", json!({}))),
            p("klo@pair.com", at("Kim Lo", Some("Pair"), "pair.com", json!({}))),
            p("jennings.noreen@gmail.com", at("Noreen Jennings", None, "gmail.com", json!({}))),
            p("jennings.noreen1@gmail.com", at("Noreen Jennings", None, "gmail.com", json!({}))),
            p("r1@acmeone.com", at("Robert Robert", Some("Acme One"), "acmeone.com", json!({ "phone": "+14155550101" }))),
            p("rr@acmetwo.com", at("Robert Robert", Some("Acme Two"), "acmetwo.com", json!({ "phone": "+14155550101" }))),
            p("lou.fox@lone.com", at("Lou Fox", Some("Lone"), "lone.com", json!({ "phone": "+14155550177" }))),
            p("lfox@lone.com", at("Lou Fox", Some("Lone"), "lone.com", json!({ "phone": "+14155550177" }))),
        ],
    );
    // The import itself already used the new rules: no Deb Spence, Noreen Jennings or Robert Robert pairs.
    let open = |a: &str, b: &str| {
        !e.pg(
            "select 1 from public.directory_match_candidates where status = 'open' and (a_key, b_key) in (($1, $2), ($2, $1))",
            &[json!(format!("e:{a}")), json!(format!("e:{b}"))],
        )
        .is_empty()
    };
    assert!(!open("deb.spence@telus.net", "dspence@telus.net") && !open("jennings.noreen@gmail.com", "jennings.noreen1@gmail.com"));
    assert!(open("kim.lo@pair.com", "klo@pair.com"));
    // What an older climbOS left: pending pairs the new rules reject, one marked Not the same, one still good.
    let deb = old_pair(&e, "deb.spence@telus.net", "dspence@telus.net", 0.9, &["Same name at the same company"], "open");
    let noreen = old_pair(&e, "jennings.noreen@gmail.com", "jennings.noreen1@gmail.com", 0.9, &["Same name at the same company"], "open");
    let kept_apart = old_pair(&e, "r1@acmeone.com", "rr@acmetwo.com", 0.85, &["Same phone and a similar name"], "separate");
    let kim = old_pair(&e, "kim.lo@pair.com", "klo@pair.com", 0.5, &["Something old"], "open");
    // And an automatic merge it made at 97% that the new rules wouldn't.
    let m = &e.dir.model;
    let merge = |a: &str, b: &str, reasons: &[&str]| {
        m.add_changes(&[ChangeInput {
            record_key: format!("e:{b}"),
            person_id: Some(e.id_of(b)),
            kind: "merge".into(),
            value: Some(format!("e:{a}")),
            source: "match".into(),
            confidence: Some(0.97),
            detail: Some(json!({ "reasons": reasons })),
            ..Default::default()
        }])
        .unwrap()
        .remove(0)
    };
    // (the Not the same pair above is kept apart; this one merged before that decision existed)
    e.pg("update public.directory_match_candidates set status = 'open' where id = $1", &[json!(kept_apart)]);
    let robert = merge("r1@acmeone.com", "rr@acmetwo.com", &["Same phone and a similar name"]);
    // Lou Fox twice (same phone and name) was merged automatically by the import, at 98%: the new rules agree.
    let lou = e.pg_one("select id::text as id from public.directory_changes where kind = 'merge' and source = 'match' and value like '%lone.com'", &[])["id"].clone();
    assert!(lou.is_string(), "the import merged Lou Fox");
    m.apply_pending(None, None, None).unwrap();
    e.pg("update public.directory_match_candidates set status = 'separate' where id = $1", &[json!(kept_apart)]);
    assert_eq!(e.q("select count(*)::int as n from $people where full_name = 'Robert Robert'")[0]["n"], json!(1));

    // The job is queued once, and runs.
    let job = queue_match_recheck(&e.dir.pg, false).unwrap().expect("queued");
    assert_eq!(queue_match_recheck(&e.dir.pg, false).unwrap(), Some(job.clone()));
    recheck_job(&e.dir.pg, m, &json!({ "directory_job_id": job }), &e.job_ctx(), std::time::Duration::from_millis(20)).unwrap();
    let row = e.pg_one("select status, result from public.directory_jobs where id = $1", &[json!(job)]);
    assert_eq!(row["status"], json!("done"), "{row:?}");
    let detail = row["result"]["detail"].as_str().unwrap().to_string();
    assert!(detail.contains("were dropped"), "{detail}");
    assert!(row["result"]["dropped"].as_u64().unwrap() >= 2, "{row:?}");
    assert!(!still_there(&e, &deb) && !still_there(&e, &noreen));
    assert!(still_there(&e, &kept_apart), "a Not the same decision stays");
    let k = e.pg_one("select score, reasons from public.directory_match_candidates where id = $1", &[json!(kim)]);
    assert_eq!(k["reasons"], json!(["Same name at the same company"]), "{k:?}");
    // Done once: not queued again.
    assert!(recheck_done(&e.dir.pg));
    assert_eq!(queue_match_recheck(&e.dir.pg, false).unwrap(), None);

    // Merges to check: Robert Robert (a placeholder name), not Lou Fox.
    let list = e.ok("climbos_directory_merge_checks", json!({}));
    assert_eq!(list["open"], json!(1), "{list}");
    let entry = &list["entries"][0];
    assert_eq!(entry["id"], json!(robert));
    assert_eq!(entry["why"], json!(climbos_directory::local::matching::WHY_JUNK));
    assert_eq!(entry["pct_then"], json!(97.0));
    assert_eq!(entry["a"]["name"], json!("Robert Robert"));
    assert!(entry["can_undo"].as_bool().unwrap());
    assert!(!list["entries"].as_array().unwrap().iter().any(|x| x["id"] == lou));
    // Staff only.
    let (s, _) = e.rpc("climbos_directory_merge_checks", json!({}), &caller(EDITOR));
    assert_eq!(s, 403);
    let (s, b) = e.rpc("climbos_directory_merge_check_decide", json!({ "decision": "maybe", "ids": [robert] }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("Choose Keep or Undo.")));
    // Undo splits the records again through the merge undo.
    let r = e.ok("climbos_directory_merge_check_decide", json!({ "decision": "undo", "ids": [robert] }));
    assert_eq!(r["mode"], json!("inline"), "{r}");
    assert!(r["summary"].as_str().unwrap().starts_with("1 merge undone"), "{r}");
    assert_eq!(e.q("select count(*)::int as n from $people where full_name = 'Robert Robert'")[0]["n"], json!(2));
    let after = e.ok("climbos_directory_merge_checks", json!({}));
    assert_eq!((after["open"].clone(), after["undone"].clone()), (json!(0), json!(1)));
    let (s, _) = e.rpc("climbos_directory_merge_check_decide", json!({ "decision": "undo", "ids": [robert] }), &caller(OWNER));
    assert_eq!(s, 404);
}

#[test]
fn keeping_merges_and_the_summary() {
    let Some((e, _g)) = env("recheck-keep") else { return };
    e.pg("insert into climbos_local.directory_merge_checks (change_id, record_key, value, score, why) values (gen_random_uuid(), 'e:b@x.com', 'e:a@x.com', 0, 'x')", &[]);
    // An entry whose merge row isn't there is never listed (the list joins the change rows).
    assert_eq!(e.ok("climbos_directory_merge_checks", json!({}))["entries"], json!([]));
    let id = e.pg_one(
        "insert into public.directory_changes (record_key, kind, value, source, confidence, detail) values ('e:b@k.com', 'merge', 'e:a@k.com', 'match', 0.96, '{\"reasons\": [\"Same name at the same company\"]}') returning id::text as id",
        &[],
    )["id"]
        .as_str()
        .unwrap()
        .to_string();
    e.pg("insert into climbos_local.directory_merge_checks (change_id, record_key, value, score, reasons, why) values ($1::uuid, 'e:b@k.com', 'e:a@k.com', 0.9, '[\"Same name at the same company\"]', 'Now 90% alike')", &[json!(id)]);
    let r = e.ok("climbos_directory_merge_check_decide", json!({ "decision": "keep", "all": true }));
    assert!(r["summary"].as_str().unwrap().contains("kept"), "{r}");
    assert_eq!(e.pg_one("select status, decided_by::text as by from climbos_local.directory_merge_checks where change_id = $1::uuid", &[json!(id)])["by"], json!(OWNER));

    let r = RecheckResult { checked: 60_012, dropped: 41_200, rescored: 3_100, merges_checked: 900, merges_listed: 12, merges_skipped: 2, ..Default::default() };
    assert_eq!(
        recheck_summary(&r),
        "Checked 60,012 possible duplicates with the new rules: 41,200 no longer qualify and were dropped, 3,100 re-scored (pairs marked Not the same are kept); \
         12 of 900 past automatic merges to check under Merges to check; 2 merges couldn't be checked (their original rows weren't kept)"
    );
}

#[test]
fn the_pair_assist_step_stays_in_the_review_band() {
    use climbos_directory::local::matching::{set_pair_assist, AssistAnswer, AssistPair};
    let Some((e, _g)) = env("assist") else { return };
    // A step that tries to make every pair a sure match: it may only move scores within the review band.
    set_pair_assist(Some(std::sync::Arc::new(|pairs: &[AssistPair]| {
        Ok(pairs
            .iter()
            .map(|p| AssistAnswer {
                score: Some(0.99),
                reason: Some(("Same team page".into(), format!("Both {} pages list the same role", p.person_a.get("full_name").and_then(Value::as_str).unwrap_or("?")))),
                not_sure: false,
                ..Default::default()
            })
            .collect())
    })));
    let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        e.import(
            "Assist",
            &[person("kim.lo@pair.com", at("Kim Lo", Some("Pair"), "pair.com", json!({}))), person("klo@pair.com", at("Kim Lo", Some("Pair"), "pair.com", json!({})))],
        );
        let list = e.ok("climbos_directory_candidates", json!({}));
        let c = &list["candidates"][0];
        assert_eq!(c["pct"], json!(94), "{c}");
        assert_eq!(c["reasons"], json!(["Same name at the same company", "Same team page"]));
        assert_eq!(c["assist"]["explanation"], json!("Both Kim Lo pages list the same role"));
        // A stored pair the step hasn't seen (from before it existed) is picked up later, where it stopped.
        e.pg("delete from climbos_local.directory_match_assist", &[]);
        e.pg("update public.directory_match_candidates set score = 0.8, reasons = '[\"Same name at the same company\"]'", &[]);
        let n = e.dir.model.assist_open_pairs(&|_, _| {}, None).unwrap();
        assert_eq!(n, 1);
        assert_eq!(e.ok("climbos_directory_candidates", json!({}))["candidates"][0]["pct"], json!(94));
        assert_eq!(e.dir.model.assist_open_pairs(&|_, _| {}, None).unwrap(), 0);
    }));
    set_pair_assist(None);
    if let Err(p) = out {
        std::panic::resume_unwind(p);
    }
}

#[test]
fn a_merge_keeps_every_email_and_phone_with_the_best_first() {
    let Some((e, _g)) = env("best-email") else { return };
    let li = |slug: &str| json!({ "linkedin_url": format!("linkedin.com/in/{slug}") });
    // Ann's work address first, her gmail address in a later import: the same LinkedIn profile merges them, and with
    // neither verified and the same trust, the most recent address is the best one (owner, 2026-12-03).
    e.import("First", &[person("ann.lee@annco.com", at("Ann Lee", Some("Annco"), "annco.com", json!({ "phone": "+14155550111", "linkedin_url": "linkedin.com/in/ann-lee-1" })))]);
    e.import("Second", &[person("ann.lee@gmail.com", at("Ann Lee", Some("Annco"), "annco.com", json!({ "phone": "+14155550122", "linkedin_url": "linkedin.com/in/ann-lee-1" })))]);
    let ann = e.q("select id, email, other_emails, phone, other_phones from $people where full_name = 'Ann Lee'");
    assert_eq!(ann.len(), 1, "{ann:?}");
    assert_eq!(ann[0]["email"], json!("ann.lee@gmail.com"));
    assert_eq!(ann[0]["other_emails"], json!(["ann.lee@annco.com"]));
    assert_eq!(ann[0]["phone"], json!("+14155550122"));
    assert_eq!(ann[0]["other_phones"], json!(["+14155550111"]));
    // A verified address beats a newer one.
    e.import("Third", &[person("bo@boco.com", at("Bo Ray", Some("Boco"), "boco.com", with_status(li("bo-ray"), "valid")))]);
    e.import("Fourth", &[person("bo.ray@gmail.com", at("Bo Ray", Some("Boco"), "boco.com", li("bo-ray")))]);
    let bo = e.q("select email, other_emails from $people where full_name = 'Bo Ray'");
    assert_eq!((bo.len(), bo[0]["email"].clone(), bo[0]["other_emails"].clone()), (1, json!("bo@boco.com"), json!(["bo.ray@gmail.com"])));
    // Search pages and the record view show the others too.
    let id = ann[0]["id"].as_i64().unwrap();
    let c = e.dir.model.connect().unwrap();
    let others = super::super::search::page_others(&c, &e.dir, &[id]).unwrap();
    let o = others.get(&id).cloned().unwrap();
    assert_eq!((o.emails, o.phones), (vec!["ann.lee@annco.com".to_string()], vec!["+14155550111".to_string()]));
    let rec = e.ok("climbos_directory_person", json!({ "id": id }));
    let rec = if rec.get("person").is_some() { rec["person"].clone() } else { rec };
    assert_eq!(rec["other_emails"], json!(["ann.lee@annco.com"]), "{rec}");
}

fn with_status(v: Value, status: &str) -> Value {
    let mut o = v.as_object().cloned().unwrap_or_default();
    o.insert("email_status".into(), json!(status));
    Value::Object(o)
}
