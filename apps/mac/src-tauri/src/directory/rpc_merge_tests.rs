//! Possible duplicates end to end through the app's router (bulk.test.ts, unmerge.test.ts): filters and pages,
//! "select every pair matching", chains, stale pairs, reruns, Not the same, who may decide, the merge log and Undo
//! (single, after rebuilds, older than 30 days, from a teammate's Mac), and big batches as jobs with their bars.

use std::time::Duration;

use serde_json::{json, Value};

use super::super::bulk::{bulk_decide_job, run_bulk_decide, BulkOptions, Decision};
use super::super::merged::{ChangeInput, RebuildOptions};
use super::super::pg::Row;
use super::super::rpc_testkit::{caller, env, person, Env, EDITOR, OWNER};
use super::super::unmerge::unmerge_job;

fn at(name: &str, company: &str, domain: &str, more: Value) -> Value {
    let mut o = json!({ "full_name": name, "company_name": company, "company_domain": domain, "website": domain, "city": "Austin", "country": "US" }).as_object().cloned().unwrap();
    o.extend(more.as_object().cloned().unwrap_or_default());
    Value::Object(o)
}

fn pair_for(e: &Env, a: &str, b: &str) -> Row {
    e.pg_one(
        "select id::text, record_type, a_key, b_key, a_id::text, b_id::text, status from public.directory_match_candidates where (a_key, b_key) in (($1, $2), ($2, $1))",
        &[json!(format!("e:{a}")), json!(format!("e:{b}"))],
    )
}

fn id(r: &Row) -> String {
    r["id"].as_str().unwrap().to_string()
}

fn count(e: &Env, wh: &str) -> i64 {
    e.q(&format!("select count(*)::int as n from $people where {wh}"))[0]["n"].as_i64().unwrap()
}

fn status_of(e: &Env, pair: &str) -> String {
    e.pg_one("select status from public.directory_match_candidates where id = $1", &[json!(pair)])["status"].as_str().unwrap().to_string()
}

fn small(e: &Env) {
    let p = |email: &str, name: &str, co: &str, d: &str| person(email, at(name, co, d, json!({})));
    e.import(
        "Small",
        &[
            // A chain: three addresses for one Jo Ray (three pairs, A~B, A~C, B~C).
            p("jo.ray@chain.com", "Jo Ray", "Chain", "chain.com"),
            p("jray@chain.com", "Jo Ray", "Chain", "chain.com"),
            p("j.ray@chain.com", "Jo Ray", "Chain", "chain.com"),
            // Nicknames.
            p("bob.ware@nick.com", "Bob Ware", "Nick", "nick.com"),
            p("rware@nick.com", "Robert Ware", "Nick", "nick.com"),
            // Plain pairs.
            p("kim.lo@pair.com", "Kim Lo", "Pair", "pair.com"),
            p("klo@pair.com", "Kim Lo", "Pair", "pair.com"),
            p("ann.ode@pair2.com", "Ann Ode", "Pair Two", "pair2.com"),
            p("aode@pair2.com", "Ann Ode", "Pair Two", "pair2.com"),
            p("lee.vu@pair3.com", "Lee Vu", "Pair Three", "pair3.com"),
            p("lvu@pair3.com", "Lee Vu", "Pair Three", "pair3.com"),
        ],
    );
}

const NICK: &str = "Same surname at the same company, first names a nickname apart";
const NAME_CO: &str = "Same name at the same company";

#[test]
fn filters_pages_selection_merging_and_who_may() {
    let Some((e, _g)) = env("bulk") else { return };
    small(&e);

    // A page at a time, filtered by similarity and reason, with what each filter would keep.
    let all = e.ok("climbos_directory_candidates", json!({ "lim": 2 }));
    let total = all["total"].as_i64().unwrap();
    assert!(total >= 7, "{all}");
    assert_eq!(all["matching"], all["total"]);
    assert_eq!(all["candidates"].as_array().unwrap().len(), 2);
    let first = &all["candidates"][0];
    assert!(first["a"].is_object() && first["b"].is_object(), "{first}");
    let page2 = e.ok("climbos_directory_candidates", json!({ "lim": 2, "offset": 2 }));
    assert!(page2["candidates"].as_array().unwrap().iter().all(|c| c["id"] != first["id"]));
    assert_eq!(first["pct"].as_f64().unwrap(), (first["score"].as_f64().unwrap() * 100.0).round());
    assert_eq!(all["pcts"].as_array().unwrap().iter().map(|x| x["n"].as_i64().unwrap()).sum::<i64>(), total);
    let reason_n = |r: &str| all["reasons"].as_array().unwrap().iter().find(|x| x["reason"] == r).map(|x| x["n"].as_i64().unwrap());
    assert_eq!(reason_n(NICK), Some(1));
    assert!(reason_n(NAME_CO).unwrap() >= 6);
    let by_reason = e.ok("climbos_directory_candidates", json!({ "reasons": [NICK] }));
    assert_eq!(by_reason["matching"], 1);
    let top = all["pcts"].as_array().unwrap().iter().map(|p| p["pct"].as_i64().unwrap()).max().unwrap();
    let band = e.ok("climbos_directory_candidates", json!({ "min_pct": top, "max_pct": 100 }));
    assert_eq!(band["matching"], all["pcts"].as_array().unwrap().iter().find(|p| p["pct"] == top).unwrap()["n"]);
    assert_eq!(e.ok("climbos_directory_candidates", json!({ "min_pct": 100, "record_type": "company" }))["matching"], 0);

    // A filter selects every matching pair across pages, less the ones unticked; the dry run shows how records join.
    let named = e.ok("climbos_directory_candidates", json!({ "lim": 200, "reasons": [NAME_CO] }));
    let except = named["candidates"][0]["id"].clone();
    let dry = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": { "reasons": [NAME_CO] }, "except": [except], "dry_run": true }));
    assert_eq!(dry["count"].as_i64().unwrap(), named["matching"].as_i64().unwrap() - 1);
    assert_eq!(dry["people"], dry["count"]);
    assert_eq!(dry["inline"], true);
    assert_eq!(dry["examples"].as_array().unwrap().len(), 3);
    assert!(dry["examples"].as_array().unwrap().iter().all(|x| x["id"] != except && x.get("a").is_some()));
    let nick = e.ok("climbos_directory_candidates", json!({ "reasons": [NICK] }))["candidates"][0]["id"].clone();
    let plus = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": { "reasons": [NAME_CO] }, "except": [except], "include": [nick], "dry_run": true }));
    assert_eq!(plus["count"].as_i64().unwrap(), dry["count"].as_i64().unwrap() + 1);
    assert!(e.pg("select 1 from public.directory_match_candidates where status <> 'open'", &[]).is_empty());

    // Who may: platform owners and admins only, as the single buttons; bad input is refused.
    let editor = caller(EDITOR);
    assert_eq!(e.rpc("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": {} }), &editor).0, 403);
    assert_eq!(e.rpc("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": {}, "dry_run": true }), &editor).0, 403);
    assert_eq!(e.rpc("climbos_directory_candidates", json!({}), &editor).0, 403);
    assert_eq!(e.rpc("climbos_directory_decide", json!({}), &editor).0, 403);
    // A team Admin (not the Owner) may.
    let was = e.pg_one("select role from public.team_members where user_id = $1", &[json!(EDITOR)]).get("role").cloned();
    e.db.pg.query("insert into public.team_members (user_id, role, added_by) values ($1, 'admin', $2) on conflict (user_id) do update set role = 'admin'", &[json!(EDITOR), json!(OWNER)]).unwrap();
    assert_eq!(e.rpc("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": {}, "dry_run": true }), &editor).0, 200);
    match was {
        Some(r) => e.db.pg.query("update public.team_members set role = $2 where user_id = $1", &[json!(EDITOR), r]).unwrap(),
        None => e.db.pg.query("delete from public.team_members where user_id = $1", &[json!(EDITOR)]).unwrap(),
    };
    let (s, b) = e.rpc("climbos_directory_bulk_decide", json!({ "decision": "maybe", "ids": [] }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("Choose Merge or Not the same.")));
    let (s, b) = e.rpc("climbos_directory_bulk_decide", json!({ "decision": "merge" }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("Choose some pairs.")));
    let (s, b) = e.rpc("climbos_directory_bulk_decide", json!({ "decision": "merge", "ids": [] }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("None of the chosen pairs is still waiting for a decision.")));

    // A chain (A~B, B~C) joins into one person, the smallest id, whatever the order.
    let ab = pair_for(&e, "jo.ray@chain.com", "jray@chain.com");
    let bc = pair_for(&e, "jray@chain.com", "j.ray@chain.com");
    let ac = pair_for(&e, "jo.ray@chain.com", "j.ray@chain.com");
    let ids: Vec<i64> = ["jo.ray@chain.com", "jray@chain.com", "j.ray@chain.com"].iter().map(|m| e.id_of(m)).collect();
    let r = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "ids": [id(&bc), id(&ab)] }));
    assert_eq!(r["mode"], "inline");
    for (k, v) in [("requested", 2), ("decided", 2), ("already_decided", 0), ("gone", 0), ("records_merged", 2)] {
        assert_eq!(r["result"][k], v, "{k}: {r}");
    }
    assert_eq!(r["summary"], "2 of 2 pairs merged");
    let jo = e.q("select id, email, other_emails from $people where email like '%@chain.com' or list_has_any(other_emails, ['jo.ray@chain.com', 'jray@chain.com', 'j.ray@chain.com'])");
    assert_eq!(jo.len(), 1);
    assert_eq!(jo[0]["id"].as_i64().unwrap(), *ids.iter().min().unwrap());
    let changes = e.pg("select detail, made_by::text from public.directory_changes where kind = 'merge' and source = 'edit' and record_key like 'e:%@chain.com'", &[]);
    assert_eq!(changes.len(), 2);
    assert!(changes.iter().all(|c| c["made_by"] == OWNER && c["detail"]["bulk"].is_string()));
    let audit = e.pg("select actor_id::text, details from public.audit_log where action = 'admin.directory_bulk_merge'", &[]);
    assert_eq!(audit.len(), 1);
    assert_eq!(audit[0]["actor_id"], OWNER);
    assert_eq!(audit[0]["details"]["decided"], 2);
    // The third pair (A~C) is now one record: merging it closes it without another change row.
    let again = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "ids": [id(&ac)] }));
    assert_eq!((again["result"]["decided"].clone(), again["result"]["already_one"].clone()), (json!(0), json!(1)));
    assert_eq!(status_of(&e, &id(&ac)), "merged");
    assert_eq!(e.pg("select 1 from public.directory_changes where kind = 'merge' and record_key like 'e:%@chain.com'", &[]).len(), 2);

    // Safe to run again: decided pairs are skipped and nothing is recorded twice.
    let kim = id(&pair_for(&e, "kim.lo@pair.com", "klo@pair.com"));
    let m = &e.dir.model;
    let one = run_bulk_decide(&e.db.pg, m, &BulkOptions::new(std::slice::from_ref(&kim), Decision::Merge, Some(OWNER.into()), "t1")).unwrap();
    assert_eq!((one.decided, one.already_decided), (1, 0));
    let before = e.pg("select 1 from public.directory_changes where record_key like 'e:%@pair.com'", &[]).len();
    let two = run_bulk_decide(&e.db.pg, m, &BulkOptions::new(&[kim.clone(), kim.clone()], Decision::Merge, Some(OWNER.into()), "t2")).unwrap();
    assert_eq!((two.requested, two.decided, two.already_decided), (1, 0, 1));
    assert_eq!(e.pg("select 1 from public.directory_changes where record_key like 'e:%@pair.com'", &[]).len(), before);
    assert_eq!(count(&e, "email like '%@pair.com' or list_has_any(other_emails, ['kim.lo@pair.com', 'klo@pair.com'])"), 1);

    // A pair whose record is no longer in the directory is skipped and left in the list.
    let stale = e.pg_one(
        "insert into public.directory_match_candidates (record_type, a_key, b_key, a_id, b_id, score, reasons) values ('person', 'e:ann.ode@pair2.com', 'e:nobody@gone.com', 1, 999999, 0.9, '[\"Same name at the same company\"]') returning id::text",
        &[],
    );
    let ann = id(&pair_for(&e, "ann.ode@pair2.com", "aode@pair2.com"));
    let r = run_bulk_decide(&e.db.pg, m, &BulkOptions::new(&[id(&stale), ann], Decision::Merge, Some(OWNER.into()), "t3")).unwrap();
    assert_eq!((r.requested, r.decided, r.gone), (2, 1, 1));
    assert_eq!(status_of(&e, &id(&stale)), "open");
    assert!(e.pg("select 1 from public.directory_changes where record_key = 'e:nobody@gone.com'", &[]).is_empty());
    e.pg("delete from public.directory_match_candidates where id = $1", &[json!(id(&stale))]);

    // Not the same: many pairs apart, recorded as separate change rows, never merged later.
    let bob = id(&pair_for(&e, "bob.ware@nick.com", "rware@nick.com"));
    let lee = id(&pair_for(&e, "lee.vu@pair3.com", "lvu@pair3.com"));
    let r = e.ok("climbos_directory_bulk_decide", json!({ "decision": "separate", "ids": [bob, lee] }));
    assert_eq!((r["result"]["decision"].clone(), r["result"]["decided"].clone(), r["result"]["records_merged"].clone()), (json!("separate"), json!(2), json!(0)));
    assert_eq!(r["summary"], "2 of 2 pairs marked not the same");
    assert_eq!(status_of(&e, &bob), "separate");
    assert_eq!(status_of(&e, &lee), "separate");
    assert_eq!(e.pg("select 1 from public.directory_changes where kind = 'separate' and detail ? 'bulk'", &[]).len(), 2);
    assert_eq!(count(&e, "email in ('lee.vu@pair3.com', 'lvu@pair3.com')"), 2);
    assert_eq!(e.pg("select 1 from public.audit_log where action = 'admin.directory_bulk_separate'", &[]).len(), 1);

    // The single buttons: Not the same, then the same pair again is already decided.
    let (s, b) = e.rpc("climbos_directory_decide", json!({ "id": bob, "decision": "merge" }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (404, json!("That pair was already decided.")));
    let (s, _) = e.rpc("climbos_directory_decide", json!({ "id": "nope", "decision": "merge" }), &caller(OWNER));
    assert_eq!(s, 400);
}

#[test]
fn the_merge_log_and_undo() {
    let Some((e, _g)) = env("unmerge") else { return };
    let p = |email: &str, name: &str, title: &str, co: &str, d: &str| person(email, at(name, co, d, json!({ "title": title })));
    e.import(
        "Small",
        &[
            p("kim.lo@single.com", "Kim Lo", "Analyst", "Single", "single.com"),
            p("klo@single.com", "Kim Lo", "Lead Analyst", "Single", "single.com"),
            p("ann.ode@rebuild.com", "Ann Ode", "CEO", "Rebuild", "rebuild.com"),
            p("aode@rebuild.com", "Ann Ode", "Founder", "Rebuild", "rebuild.com"),
            p("lee.vu@old.com", "Lee Vu", "CTO", "Old", "old.com"),
            p("lvu@old.com", "Lee Vu", "CTO", "Old", "old.com"),
            p("mo.ray@sync.com", "Mo Ray", "COO", "Sync", "sync.com"),
            p("mray@sync.com", "Mo Ray", "COO", "Sync", "sync.com"),
        ],
    );
    let log = || e.ok("climbos_directory_merge_log", json!({ "lim": 50 }))["entries"].as_array().unwrap().clone();
    let entry_of = |id: &str| log().into_iter().find(|x| x["id"] == id).unwrap();

    // A single merge is in the merge log, and Undo splits the records and reopens the pair.
    let pair = id(&pair_for(&e, "kim.lo@single.com", "klo@single.com"));
    let before: Vec<i64> = ["kim.lo@single.com", "klo@single.com"].iter().map(|m| e.id_of(m)).collect();
    // The second Kim is in a workspace already.
    e.ok("directory_add_to_leads", json!({ "ws": e.ws, "people": [before[1]] }));
    let contact = e.pg_one("select id::text from public.contacts where email = 'klo@single.com'", &[])["id"].as_str().unwrap().to_string();
    let linked = || e.pg_one("select source from public.contacts where id = $1", &[json!(contact)])["source"].clone();
    let decided = e.ok("climbos_directory_decide", json!({ "id": pair, "decision": "merge" }));
    assert_eq!(decided["decided"], "merge");
    let entry = decided["entry"].as_str().unwrap().to_string();
    assert_eq!(count(&e, "email like '%@single.com'"), 1);
    assert_eq!(crate::directory::rpc::js_num(Some(&linked()["person_id"])) as i64, before[0].min(before[1]));
    assert_eq!(linked()["origin_key"], "e:klo@single.com");
    let en = entry_of(&entry);
    for (k, v) in [("kind", json!("single")), ("record_type", json!("person")), ("pairs", json!(1)), ("records", json!(2)), ("can_undo", json!(true)), ("undone_pairs", json!(0))] {
        assert_eq!(en[k], v, "{k}: {en}");
    }
    assert_eq!(en["made_by"], json!({ "id": OWNER, "name": "owner" }));
    assert_eq!(en["examples"][0]["a"]["key"], "e:kim.lo@single.com");
    assert_eq!(en["examples"][0]["a"]["name"], "Kim Lo");
    let dry = e.ok("climbos_directory_unmerge", json!({ "entry": entry, "dry_run": true }));
    for (k, v) in [("count", json!(1)), ("records", json!(2)), ("groups", json!(1)), ("inline", json!(true))] {
        assert_eq!(dry[k], v, "{k}: {dry}");
    }
    let r = e.ok("climbos_directory_unmerge", json!({ "entry": entry }));
    assert_eq!(r["mode"], "inline");
    assert_eq!((r["result"]["undone"].clone(), r["result"]["records_back"].clone(), r["result"]["reopened"].clone()), (json!(1), json!(1), json!(1)));
    assert!(r["summary"].as_str().unwrap().starts_with("1 merge undone"), "{r}");
    // The workspace contact is linked to the record it was added from again.
    assert_eq!(r["result"]["contacts"], json!(1));
    assert_eq!(crate::directory::rpc::js_num(Some(&linked()["person_id"])) as i64, before[1]);
    assert_eq!(linked()["record_key"], "e:klo@single.com");
    let after = e.q("select id, email, other_emails, title from $people where email like '%@single.com' order by id");
    let mut sorted = before.clone();
    sorted.sort();
    assert_eq!(after.iter().map(|p| p["id"].as_i64().unwrap()).collect::<Vec<_>>(), sorted);
    assert!(after.iter().all(|p| p["other_emails"].is_null()));
    assert_eq!(after.iter().find(|p| p["email"] == "klo@single.com").unwrap()["title"], "Lead Analyst");
    assert_eq!(pair_for(&e, "kim.lo@single.com", "klo@single.com")["status"], "open");
    let en = entry_of(&entry);
    assert_eq!((en["undone_pairs"].clone(), en["can_undo"].clone(), en["undone_by"]["id"].clone()), (json!(1), json!(false), json!(OWNER)));
    assert_eq!(e.pg("select actor_id::text from public.audit_log where action = 'admin.directory_unmerge' and target_id = $1", &[json!(entry)]).len(), 1);
    let (s, b) = e.rpc("climbos_directory_unmerge", json!({ "entry": entry }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("That merge was already undone.")));

    // Through rebuilds: the merge stays, Undo still splits the records, and they stay split.
    let ann = id(&pair_for(&e, "ann.ode@rebuild.com", "aode@rebuild.com"));
    let entry2 = e.ok("climbos_directory_decide", json!({ "id": ann, "decision": "merge" }))["entry"].as_str().unwrap().to_string();
    let full = RebuildOptions { on_progress: &|_, _, _| {}, should_stop: None, every: None, full: true };
    let quick = RebuildOptions { on_progress: &|_, _, _| {}, should_stop: None, every: None, full: false };
    e.dir.model.rebuild(&full).unwrap();
    assert_eq!(count(&e, "email like '%@rebuild.com'"), 1);
    e.dir.model.rebuild(&quick).unwrap();
    assert_eq!(count(&e, "email like '%@rebuild.com'"), 1);
    e.ok("climbos_directory_unmerge", json!({ "entry": entry2 }));
    assert_eq!(count(&e, "email like '%@rebuild.com'"), 2);
    e.dir.model.rebuild(&full).unwrap();
    assert_eq!(count(&e, "email like '%@rebuild.com'"), 2);
    assert_eq!(count(&e, "email like '%@single.com'"), 2);

    // Older than 30 days: shown without Undo and refused; only platform owners and admins may undo.
    let lee = id(&pair_for(&e, "lee.vu@old.com", "lvu@old.com"));
    let old = e.ok("climbos_directory_decide", json!({ "id": lee, "decision": "merge" }))["entry"].as_str().unwrap().to_string();
    let editor = caller(EDITOR);
    assert_eq!(e.rpc("climbos_directory_merge_log", json!({}), &editor).0, 403);
    assert_eq!(e.rpc("climbos_directory_unmerge", json!({ "entry": old, "dry_run": true }), &editor).0, 403);
    assert_eq!(e.rpc("climbos_directory_unmerge", json!({ "entry": old }), &editor).0, 403);
    e.pg("update public.directory_changes set made_at = now() - interval '31 days' where id = $1", &[json!(old)]);
    let en = entry_of(&old);
    assert_eq!((en["can_undo"].clone(), en["undone_pairs"].clone()), (json!(false), json!(0)));
    let (s, b) = e.rpc("climbos_directory_unmerge", json!({ "entry": old }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("Merges can be undone for 30 days. This one is older.")));
    assert_eq!(count(&e, "email like '%@old.com'"), 1);
    let (s, b) = e.rpc("climbos_directory_unmerge", json!({ "entry": "nope" }), &caller(OWNER));
    assert_eq!((s, b["message"].clone()), (400, json!("Choose a merge from the merge log.")));

    // An unmerge from a teammate's Mac: a change row with keys only; folding it in here splits the records the same way.
    let mo = id(&pair_for(&e, "mo.ray@sync.com", "mray@sync.com"));
    let entry3 = e.ok("climbos_directory_decide", json!({ "id": mo, "decision": "merge" }))["entry"].as_str().unwrap().to_string();
    assert_eq!(count(&e, "email like '%@sync.com'"), 1);
    let merge = e.pg_one("select record_key, value from public.directory_changes where id = $1", &[json!(entry3)]);
    let m = &e.dir.model;
    let ch = |kind: &str, key: &str, value: &str, detail: Value| ChangeInput {
        record_key: key.into(),
        kind: kind.into(),
        value: Some(value.into()),
        source: "edit".into(),
        made_by: Some(EDITOR.into()),
        detail: Some(detail),
        ..Default::default()
    };
    let (key, value) = (merge["record_key"].as_str().unwrap(), merge["value"].as_str().unwrap());
    m.add_changes(&[ch("unmerge", key, value, json!({ "merge": entry3, "bulk": "from-mac-b", "entry": entry3 }))]).unwrap();
    let r = m.apply_pending(None, None, None).unwrap();
    assert!(r.unmerged >= 1);
    assert_eq!(count(&e, "email like '%@sync.com'"), 2);
    assert_eq!(entry_of(&entry3)["undone_by"]["id"], EDITOR);
    // The same merge and unmerge arriving together on a Mac that never folded the merge in: nothing merges.
    let m2 = m.add_changes(&[ch("merge", key, value, json!({ "bulk": "late" }))]).unwrap().remove(0);
    m.add_changes(&[ch("unmerge", key, value, json!({ "merge": m2, "entry": "late" }))]).unwrap();
    m.apply_pending(None, None, None).unwrap();
    assert_eq!(count(&e, "email like '%@sync.com'"), 2);
}

/// Letters for a number (0 -> "ba", 1 -> "be", …): names and domains the clean-up rules leave alone.
fn word(i: usize) -> String {
    let (c, v) = (b"bcdfghjklmnpqrstvwxz", b"aeiou");
    let mut s = String::new();
    let mut x = i;
    loop {
        s.push(c[x % 20] as char);
        s.push(v[(x / 20) % 5] as char);
        x /= 100;
        if x == 0 {
            break;
        }
    }
    s
}

fn cap(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

#[test]
fn big_batches_run_as_jobs_with_bars() {
    let Some((e, _g)) = env("bulkjob") else { return };
    // 320 pairs: more than a request decides (BULK_INLINE_MAX).
    const PAIRS: usize = 320;
    let mut people = vec![];
    for i in 0..PAIRS {
        let w = word(i);
        let (first, last) = (cap(&word(i + 7)), cap(&w));
        let d = format!("{w}corp.com");
        let name = format!("{first} {last}");
        let co = format!("{} Corp", cap(&w));
        people.push(person(&format!("{}.{w}@{d}", first.to_lowercase()), at(&name, &co, &d, json!({ "city": "Denver" }))));
        people.push(person(&format!("{}{w}@{d}", first[..1].to_lowercase()), at(&name, &co, &d, json!({ "city": "Denver" }))));
    }
    e.import("Seeded", &people);
    let filter = json!({ "record_type": "person", "reasons": [NAME_CO] });
    let page = e.ok("climbos_directory_candidates", json!({ "lim": 50, "offset": 100, "record_type": "person", "reasons": [NAME_CO] }));
    let matching = page["matching"].as_i64().unwrap();
    assert!(matching >= PAIRS as i64, "{matching}");
    assert_eq!(page["candidates"].as_array().unwrap().len(), 50);
    let dry = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": filter, "dry_run": true }));
    assert_eq!(dry["inline"], false);
    assert_eq!(dry["count"].as_i64().unwrap(), matching);

    let started = e.ok("climbos_directory_bulk_decide", json!({ "decision": "merge", "filter": filter }));
    assert_eq!(started["mode"], "job");
    let job = started["job_id"].as_str().unwrap().to_string();
    let queued = e.pg_one("select status, kind, payload, progress from public.directory_jobs where id = $1", &[json!(job)]);
    assert_eq!((queued["kind"].clone(), queued["payload"]["decision"].clone()), (json!("directory_bulk_decide"), json!("merge")));
    assert_eq!(queued["progress"]["detail"], format!("{} pairs to merge", super::super::types::en_gb(matching as f64)));
    bulk_decide_job(&e.db.pg, &e.dir.model, &json!({ "directory_job_id": job }), &e.job_ctx(), Duration::from_millis(5)).unwrap();
    let done = e.pg_one("select status, error, result from public.directory_jobs where id = $1", &[json!(job)]);
    assert!(done["error"].is_null(), "{done:?}");
    assert_eq!(done["status"], "done");
    assert_eq!(done["result"]["decided"], started["count"]);
    assert!(done["result"]["records_merged"].as_i64().unwrap() >= PAIRS as i64);
    assert!(done["result"]["detail"].as_str().unwrap().contains("pairs merged"));
    assert_eq!(done["result"]["history"], json!(["Checking pairs", "Recording decisions", "Merging records"]));
    let outcomes = e.pg("select outcome, count(*)::int as n from climbos_local.directory_bulk_items where job_id = $1 group by 1", &[json!(job)]);
    assert_eq!(outcomes, vec![serde_json::from_value::<Row>(json!({ "outcome": "merged", "n": started["count"] })).unwrap()]);
    assert_eq!(e.pg("select 1 from public.audit_log where action = 'admin.directory_bulk_merge' and target_id = $1", &[json!(job)]).len(), 1);
    assert_eq!(count(&e, "email like '%corp.com'"), PAIRS as i64);

    // Undo the batch from the merge log, as a job: its people are separate records again.
    let log = e.ok("climbos_directory_merge_log", json!({}));
    let en = log["entries"].as_array().unwrap().iter().find(|x| x["id"] == job.as_str()).unwrap().clone();
    assert_eq!((en["kind"].clone(), en["pairs"].clone(), en["can_undo"].clone()), (json!("bulk"), started["count"].clone(), json!(true)));
    let dry = e.ok("climbos_directory_unmerge", json!({ "entry": job, "dry_run": true }));
    assert_eq!((dry["count"].clone(), dry["inline"].clone()), (started["count"].clone(), json!(false)));
    let undo = e.ok("climbos_directory_unmerge", json!({ "entry": job }));
    assert_eq!(undo["mode"], "job");
    let undo_job = undo["job_id"].as_str().unwrap().to_string();
    unmerge_job(&e.db.pg, &e.dir.model, &json!({ "directory_job_id": undo_job }), &e.job_ctx(), Duration::from_millis(5)).unwrap();
    let u = e.pg_one("select status, error, result from public.directory_jobs where id = $1", &[json!(undo_job)]);
    assert!(u["error"].is_null(), "{u:?}");
    assert_eq!(u["status"], "done");
    assert_eq!(u["result"]["history"], json!(["Recording the undo", "Splitting records"]));
    assert_eq!(u["result"]["undone"], started["count"]);
    assert!(u["result"]["detail"].as_str().unwrap().contains("merges undone"));
    assert_eq!(count(&e, "email like '%corp.com'"), 2 * PAIRS as i64);
    assert_eq!(count(&e, "email like '%corp.com' and other_emails is not null"), 0);
    assert_eq!(e.pg("select 1 from public.audit_log where action = 'admin.directory_bulk_unmerge' and target_id = $1", &[json!(job)]).len(), 1);
    let open = e.pg_one("select count(*)::int as n from public.directory_match_candidates where status = 'open' and a_key like '%corp.com'", &[]);
    assert_eq!(open["n"], started["count"]);

}
