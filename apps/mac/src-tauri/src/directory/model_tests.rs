//! The merged-record layers of Plan 10.17 end to end on a temporary Postgres cluster and DuckDB (model.test.ts, the
//! model's side): field rules and provenance, incremental rebuilds, change batches as deltas, fuzzy matching with
//! merges and undo, companies, the Possible LinkedIn review, workspace links in both directions, erasure from every
//! layer and dataset deletion.
//!
//! The import itself is another part of the port, so `import()` below stands in for it: it writes an import's source
//! rows and its people (a first version, then deltas) and calls after_import() as the import does.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};

use climbos_directory::local::merged::{merged_people_sql, source_candidates};
use climbos_directory::local::model::{merge_group_sql, parse_token, prov_type, MERGE_FIELDS};
use climbos_directory::local::sql::{lit, lit_path};
use climbos_directory::local::store::{people_column_list, DirectoryStore};

use super::linkedin_review::{linked_in_decide, page_extras, LINKEDIN_SEARCH_FIELD};
use super::links::stamp_keys;
use super::merged::{quiet_log, ApplyResult, ChangeInput, DirectoryModel, RebuildOptions};
use super::pg::Row;
use super::testing::{Scratch, TestDb};
use super::types::Caller;
use crate::db::Role;

struct Env {
    db: TestDb,
    _scratch: Scratch,
    store: Arc<DirectoryStore>,
    model: Arc<DirectoryModel>,
    n: AtomicI64,
}

fn env(name: &str) -> Option<Env> {
    let db = TestDb::start()?;
    let scratch = Scratch::new(name);
    let store = DirectoryStore::open(&scratch.0.join("directory"), scratch.duck()).unwrap();
    let model = DirectoryModel::open(store.clone(), db.pg.clone(), quiet_log(), &[]).unwrap();
    Some(Env { db, _scratch: scratch, store, model, n: AtomicI64::new(0) })
}

impl Env {
    /// Rows of a DuckDB query; `$people` is the visible people.
    fn q(&self, sql: &str) -> Vec<Row> {
        let c = self.model.connect().unwrap();
        c.rows(&sql.replace("$people", &self.store.visible_sql()), &[]).unwrap()
    }

    fn one(&self, sql: &str) -> Row {
        self.q(sql).into_iter().next().unwrap_or_default()
    }

    fn pg(&self, sql: &str, params: &[Value]) -> Vec<Row> {
        self.db.pg.query(sql, params).unwrap()
    }

    /// An import of these people (already normalised; fields by name) as dataset `name`. Returns the dataset id.
    fn import(&self, name: &str, people: &[Value]) -> String {
        let n = self.n.fetch_add(1, Ordering::SeqCst) + 1;
        let ds = self.pg("insert into public.directory_datasets (name, status) values ($1, 'ready') returning id::text as id", &[json!(name)])[0]["id"].as_str().unwrap().to_string();
        let at = 1_764_460_800_000i64 + n * 60_000;
        let tok = format!("ds:{ds}|{at}|0|1|");
        let c = self.model.connect().unwrap();
        let key = |p: &Value| p["email"].as_str().map(|e| format!("e:{e}")).or_else(|| p["linkedin_url"].as_str().map(|l| format!("l:{l}"))).unwrap();
        let keys: Vec<String> = people.iter().map(key).collect();
        let found = self.model.resolve_people(&c, &keys).unwrap();
        let first = self.store.manifest().people.is_none();
        let mut next = self.store.manifest().next_id.max(1);
        let new_from = next;
        let mut ids = vec![];
        let mut touched = vec![];
        for k in &keys {
            match found.get(k) {
                Some(id) => {
                    ids.push(*id);
                    touched.push(*id);
                }
                None => {
                    ids.push(next);
                    next += 1;
                }
            }
        }
        let rows: Vec<String> = people
            .iter()
            .zip(&ids)
            .enumerate()
            .map(|(row, (p, id))| {
                let fields: Vec<String> = MERGE_FIELDS.iter().map(|f| p.get(*f).and_then(Value::as_str).map(lit).unwrap_or_else(|| "null::varchar".into())).collect();
                format!("({id}::bigint, {}::bigint, {})", row + 1, fields.join(", "))
            })
            .collect();
        let rel = format!(
            "(select person_id, {} as dataset_id, row, epoch_ms({at}::bigint)::timestamp as imported_at, {}, {} as tok, null::{} as tk,
               coalesce(country in ('DE', 'FR', 'GB'), false) as region_blocked, '{{}}' as extra
             from (values {}) t(person_id, row, {}))",
            lit(&ds),
            MERGE_FIELDS.join(", "),
            lit(&tok),
            prov_type(),
            rows.join(", "),
            MERGE_FIELDS.join(", ")
        );
        self.model.write_source_rows(&rel, &ds, &format!("job{n}"), &mut |s| c.run(s)).unwrap();
        if first {
            // A first import: the people as a version of their own.
            self.store
                .with_lock(|| {
                    c.run("create or replace temp table m_alias (id bigint, root bigint)")?;
                    let merged = merged_people_sql(&merge_group_sql(&format!("({})", source_candidates(&self.model.sources_sql(None), None)), &[]), "null::bigint", &[]);
                    let dir = self.store.next_version_dir();
                    self.store.write_version(&c, &format!("(select {} from ({merged}))", people_column_list()), &dir, &mut |s| c.run(s), &mut |_, _| {})?;
                    self.store.switch_to(&c, &dir, |_| {})
                })
                .unwrap();
            drop(c);
            self.model.after_import(1, None, &|_, _| {}, None).unwrap();
        } else {
            let file = self.store.root.join("tmp").join(format!("touched-{n}.parquet"));
            let list = if touched.is_empty() { "null::bigint".to_string() } else { touched.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(", ") };
            c.run(&format!("copy (select id from (select unnest([{list}]) as id) where id is not null) to {} (format parquet)", lit_path(&file))).unwrap();
            self.store.with_lock(|| self.model.recompute(&c, &ids)).unwrap();
            drop(c);
            self.model.after_import(new_from, Some(&file), &|_, _| {}, None).unwrap();
        }
        ds
    }

    fn change(&self, c: ChangeInput) -> String {
        self.model.add_changes(&[c]).unwrap().remove(0)
    }

    fn apply(&self) -> ApplyResult {
        self.model.apply_pending(None, None, None).unwrap()
    }
}

fn person(email: &str, more: Value) -> Value {
    let mut o = more.as_object().cloned().unwrap_or_default();
    o.insert("email".into(), json!(email));
    o.entry("email_status").or_insert(json!("unverified"));
    Value::Object(o)
}

fn edit(key: &str, field: &str, value: &str) -> ChangeInput {
    ChangeInput { record_key: key.into(), kind: "edit".into(), field: Some(field.into()), value: Some(value.into()), source: "edit".into(), ..Default::default() }
}

fn src_of(p: &Row, field: &str) -> String {
    p["sources"][field]["source"].as_str().unwrap_or_default().to_string()
}

fn no_progress() -> RebuildOptions<'static> {
    RebuildOptions { on_progress: &|_, _, _| {}, should_stop: None, every: None, full: false }
}

fn row(v: Value) -> Row {
    serde_json::from_value(v).unwrap()
}

#[test]
fn field_rules_rebuilds_and_change_batches() {
    let Some(e) = env("rules") else { return };
    // Newer wins at equal trust; a more trusted source beats a newer one; verified beats both; every field says where
    // it came from.
    let ds_a = e.import(
        "Rules A",
        &[person(
            "max@rules.com",
            json!({ "full_name": "Max Rule", "title": "Chief Executive Officer", "company_name": "Rules Inc", "company_domain": "rules.com", "website": "rules.com", "phone": "+15128675309", "country": "US" }),
        )],
    );
    let ds_b = e.import("Rules B", &[person("max@rules.com", json!({ "full_name": "Max Rule", "title": "Chief Technology Officer", "country": "US" }))]);
    let id = e.one("select id from $people where email = 'max@rules.com'")["id"].as_i64().unwrap();
    let p = e.model.person(id).unwrap().unwrap();
    assert_eq!(p["title"], json!("Chief Technology Officer"));
    assert_eq!(src_of(&p, "title"), format!("ds:{ds_b}"));
    assert_eq!(src_of(&p, "phone"), format!("ds:{ds_a}"));
    assert_eq!(p["key"], json!("e:max@rules.com"));

    // A less trusted source (web search, 40 < dataset 50) doesn't replace it even though it's newer.
    e.change(ChangeInput { kind: "finding".into(), source: "web_search".into(), confidence: Some(0.6), ..edit("e:max@rules.com", "title", "Founder") });
    let r = e.apply();
    assert_eq!((r.applied, r.records, r.unresolved), (1, 1, 0));
    assert_eq!(e.one("select title from $people where email = 'max@rules.com'")["title"], json!("Chief Technology Officer"));
    // Verified beats any trust.
    e.change(ChangeInput { kind: "finding".into(), source: "web_search".into(), confidence: Some(0.9), verified: true, ..edit("e:max@rules.com", "title", "Chair") });
    e.apply();
    let p = e.model.person(id).unwrap().unwrap();
    assert_eq!(p["title"], json!("Chair"));
    let t = parse_token(p["prov"]["title"].as_str()).unwrap();
    assert_eq!((t.source.as_str(), t.verified, t.confidence), ("web_search", true, 0.9));
    // A team edit (trust 90) wins over unverified values; clearing works.
    e.change(ChangeInput { person_id: Some(id), ..edit("e:max@rules.com", "phone", "") });
    e.apply();
    let p = e.model.person(id).unwrap().unwrap();
    assert_eq!(p["phone"], Value::Null);
    assert_eq!(src_of(&p, "phone"), "edit");
    assert_eq!(p["sources"]["company_name"]["label"], json!("Rules A"));
    let hist: Vec<(String, String)> = p["history"].as_array().unwrap().iter().map(|h| (h["field"].as_str().unwrap_or("").into(), h["source"].as_str().unwrap_or("").into())).collect();
    assert!(hist.contains(&("phone".into(), "edit".into())) && hist.contains(&("title".into(), "web_search".into())));

    // The owner trusts dataset A above the team's edits: its phone comes back; the verified title still wins. Only Max
    // can be ranked differently (two sources and changes), so only he is re-merged.
    assert!(!e.model.rebuild_pending().trust_changed);
    e.pg(&format!("insert into public.directory_source_trust (source, trust) values ('ds:{ds_a}', 95), ('web_search', 10)"), &[]);
    e.model.load_trust().unwrap();
    assert!(e.model.rebuild_pending().trust_changed);
    let r = e.model.rebuild(&no_progress()).unwrap();
    assert_eq!((r.mode.as_str(), r.remerged), ("incremental", 1));
    let max = e.one("select title, phone from $people where email = 'max@rules.com'");
    assert_eq!((max["title"].clone(), max["phone"].clone()), (json!("Chair"), json!("+15128675309")));
    assert!(!e.model.rebuild_pending().trust_changed);

    // A later import: only the people it touched are re-merged, and a full rebuild gives the same records.
    e.import(
        "Rules C",
        &[
            person("max@rules.com", json!({ "full_name": "Max Rule", "title": "Board member", "company_name": "Rules Inc", "country": "US" })),
            person("new@rules.com", json!({ "full_name": "New Person", "title": "Chief Financial Officer", "company_name": "Rules Inc", "country": "US" })),
        ],
    );
    assert!(!e.model.rebuild_state().dirty.is_empty());
    let seen = std::sync::Mutex::new(vec![]);
    let progress = |_: &str, d: &str, _: f64| seen.lock().unwrap().push(d.to_string());
    let inc = e.model.rebuild(&RebuildOptions { on_progress: &progress, should_stop: None, every: None, full: false }).unwrap();
    assert_eq!((inc.mode.as_str(), inc.remerged), ("incremental", 2));
    assert!(seen.lock().unwrap().iter().any(|d| d.contains("changed people")));
    assert!(e.model.rebuild_state().dirty.is_empty());
    let cols = "select id, email, full_name, title, phone, company_name, company_domain, country from $people order by id";
    let after = e.q(cols);
    let full = e.model.rebuild(&RebuildOptions { full: true, ..no_progress() }).unwrap();
    assert_eq!(full.mode, "full");
    assert_eq!(e.q(cols), after);

    // A batch of changes rewrites only the records it touches, as a delta.
    let many: Vec<Value> = (0..20).map(|i| person(&format!("inc{i}@delta.io"), json!({ "full_name": format!("Inc {i}"), "title": "Engineer", "country": "US" }))).collect();
    e.import("Delta people", &many);
    let version = e.store.manifest().version;
    let deltas = e.store.manifest().delta.len();
    e.change(edit("e:inc3@delta.io", "title", "Lead engineer"));
    let r = e.apply();
    assert_eq!((r.applied, r.records, r.unresolved), (1, 1, 0));
    assert_eq!(e.store.manifest().version, version);
    assert_eq!(e.store.manifest().delta.len(), deltas + 1);
    let file = e.store.root.join(e.store.manifest().delta.last().unwrap());
    assert_eq!(e.q(&format!("select email from read_parquet({})", lit_path(&file))), vec![row(json!({ "email": "inc3@delta.io" }))]);
    assert_eq!(e.one("select title from $people where email = 'inc3@delta.io'")["title"], json!("Lead engineer"));
    assert_eq!(e.one("select count(*) as n from $people")["n"].as_i64().unwrap(), e.store.manifest().totals.people);
    // The search table follows.
    assert_eq!(e.q(&format!("select title from {} where email = 'inc3@delta.io'", e.model.search.sql()))[0]["title"], json!("Lead engineer"));

    // Changes for a record nobody has stay unresolved, and are tried again after the next import.
    e.change(edit("e:later@delta.io", "title", "Boss"));
    assert_eq!(e.apply().unresolved, 1);
    e.import("Delta late", &[person("later@delta.io", json!({ "full_name": "Late Comer" }))]);
    assert_eq!(e.one("select title from $people where email = 'later@delta.io'")["title"], json!("Boss"));
    // The automatic fold picks up a change by itself.
    e.model.start_auto_apply(50);
    e.change(edit("e:inc4@delta.io", "title", "Auto"));
    let t0 = std::time::Instant::now();
    while e.one("select title from $people where email = 'inc4@delta.io'")["title"] != json!("Auto") && t0.elapsed().as_secs() < 30 {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    e.model.stop();
    assert_eq!(e.one("select title from $people where email = 'inc4@delta.io'")["title"], json!("Auto"));
}

#[test]
fn matching_merges_undo_companies_and_linkedin_review() {
    let Some(e) = env("match") else { return };
    let at = |city: &str| json!({ "city": city, "country": "US" });
    let with = |base: Value, more: Value| {
        let mut o = base.as_object().cloned().unwrap();
        o.extend(more.as_object().cloned().unwrap());
        Value::Object(o)
    };
    e.import(
        "Fuzzy",
        &[
            person("jo.ray@fuzz.com", with(at("Austin"), json!({ "full_name": "Jo Ray", "company_name": "Fuzz", "company_domain": "fuzz.com" }))),
            person("jray@fuzz.com", with(at("Austin"), json!({ "full_name": "Jo Ray", "company_name": "Fuzz", "company_domain": "fuzz.com" }))),
            person("jonathan.rayner@fuzz.com", with(at("Austin"), json!({ "full_name": "Jonathan Rayner", "company_name": "Fuzz", "company_domain": "fuzz.com" }))),
            person("kim@acmewidgets.com", with(at("Austin"), json!({ "full_name": "Kim Ode", "company_name": "Acme Widgets", "company_domain": "acmewidgets.com" }))),
            person("lou@gmail.com", with(at("Austin"), json!({ "full_name": "Lou Ode", "company_name": "Acme Widgets Inc" }))),
            person("bob.ware@nick.com", with(at("Austin"), json!({ "full_name": "Bob Ware", "company_name": "Nick", "company_domain": "nick.com" }))),
            person("rware@nick.com", with(at("Austin"), json!({ "full_name": "Robert Ware", "company_name": "Nick", "company_domain": "nick.com" }))),
            person("ron.ware@nick.com", with(at("Austin"), json!({ "full_name": "Ron Ware", "company_name": "Nick", "company_domain": "nick.com" }))),
            person("ann.lee@annco.com", json!({ "full_name": "Ann Lee", "company_name": "Annco", "company_domain": "annco.com", "linkedin_url": "linkedin.com/in/ann-lee-1" })),
            person("ann.lee@gmail.com", json!({ "full_name": "Ann Lee", "company_name": "Annco", "company_domain": "annco.com", "linkedin_url": "linkedin.com/in/ann-lee-1" })),
        ],
    );
    // Same name at the same company, different addresses: below the automatic threshold, listed for review.
    let cands = e.pg("select id::text, a_key, b_key, score, reasons from public.directory_match_candidates where record_type = 'person' and status = 'open'", &[]);
    let key = |r: &Row, k: &str| r[k].as_str().unwrap_or("").to_string();
    let jo = cands.iter().find(|x| key(x, "a_key").contains("ray@fuzz.com") && key(x, "b_key").contains("ray@fuzz.com")).expect("Jo Ray listed").clone();
    let score = jo["score"].as_f64().unwrap();
    assert!((0.7..0.95).contains(&score));
    assert!(jo["reasons"].as_array().unwrap().contains(&json!("Same name at the same company")));
    assert!(!cands.iter().any(|x| key(x, "a_key").contains("jonathan") || key(x, "b_key").contains("jonathan")));
    // Nicknames: Bob and Robert are listed, never merged; Ron isn't Robert's nickname.
    let nick = cands.iter().filter(|x| x["reasons"].as_array().unwrap().contains(&json!("Same surname at the same company, first names a nickname apart"))).count();
    assert_eq!(nick, 1);
    assert_eq!(e.one("select count(*) as n from $people where email in ('bob.ware@nick.com', 'rware@nick.com')")["n"], json!(2));
    // A shared LinkedIn profile is sure: merged automatically.
    let ann = e.q("select email, other_emails, merged_ids from $people where email like 'ann.lee@%' or list_contains(other_emails, 'ann.lee@gmail.com')");
    assert_eq!(ann.len(), 1);
    let mut all: Vec<String> = std::iter::once(ann[0]["email"].as_str().unwrap().to_string()).chain(ann[0]["other_emails"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string())).collect();
    all.sort();
    assert_eq!(all, vec!["ann.lee@annco.com".to_string(), "ann.lee@gmail.com".to_string()]);
    // The company without a domain, same name in the same place: merged into the one with the domain.
    assert!(e.q(&format!("select key from {} where key like 'n:acme widgets%'", e.model.companies.sql())).is_empty());
    let acme = e.one(&format!("select merged_keys, people from {} where key = 'd:acmewidgets.com'", e.model.companies.sql()));
    assert_eq!((acme["merged_keys"].clone(), acme["people"].clone()), (json!(["n:acme widgets|US|austin"]), json!(2)));
    assert_eq!(e.model.company_domain("  Acme Widgets ").unwrap().as_deref(), Some("acmewidgets.com"));
    assert_eq!(e.model.company_domain("Nobody Ltd").unwrap(), None);

    // Staff decide: merge Jo Ray's two records.
    let (a, b) = (key(&jo, "a_key"), key(&jo, "b_key"));
    let merge = e.change(ChangeInput { record_key: b.clone(), kind: "merge".into(), value: Some(a.clone()), source: "edit".into(), ..Default::default() });
    let r = e.apply();
    assert_eq!((r.merged, r.unresolved), (1, 0));
    let jo_sql = "select email, other_emails, merged_ids from $people where email in ('jo.ray@fuzz.com', 'jray@fuzz.com') or list_has_any(other_emails, ['jo.ray@fuzz.com', 'jray@fuzz.com'])";
    let merged = e.q(jo_sql);
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0]["merged_ids"].as_array().unwrap().len(), 1);
    assert!(e.model.not_kept_keys(&[a.clone(), b.clone()]).unwrap().is_empty());
    // Undo: the record is split back into the two it was, and a rebuild keeps it undone.
    e.change(ChangeInput { record_key: b.clone(), kind: "unmerge".into(), value: Some(a.clone()), source: "edit".into(), detail: Some(json!({ "merge": merge })), ..Default::default() });
    let r = e.apply();
    assert_eq!(r.unmerged, 1);
    assert_eq!(e.q(jo_sql).len(), 2);
    e.model.rebuild(&RebuildOptions { full: true, ..no_progress() }).unwrap();
    assert_eq!(e.q(jo_sql).len(), 2);
    assert_eq!(e.q("select 1 from $people where email like 'ann.lee@%' and len(other_emails) = 1").len(), 1);

    // A Possible LinkedIn for Jonathan: shown on his search row until someone accepts it.
    let jid = e.one("select id from $people where email = 'jonathan.rayner@fuzz.com'")["id"].as_i64().unwrap();
    e.change(ChangeInput {
        record_key: "e:jonathan.rayner@fuzz.com".into(),
        person_id: Some(jid),
        kind: "note".into(),
        field: Some(LINKEDIN_SEARCH_FIELD.into()),
        value: Some("linkedin.com/in/jrayner".into()),
        source: "web_search".into(),
        confidence: Some(0.55),
        detail: Some(json!({ "title": "Jonathan Rayner - Fuzz" })),
        ..Default::default()
    });
    let c = e.model.connect().unwrap();
    let extras = page_extras(&c, &e.store, &e.db.pg, &[jid]).unwrap();
    drop(c);
    let cand = extras[&jid].linkedin_candidate.clone().expect("a possible LinkedIn");
    assert_eq!((cand.url.as_str(), cand.title.as_deref()), ("linkedin.com/in/jrayner", Some("Jonathan Rayner - Fuzz")));
    let caller = Caller { role: Role::Authenticated, claims: json!({ "sub": "0f8fad5b-d9cb-469f-a165-70867728950e" }) };
    let ws = "1f8fad5b-d9cb-469f-a165-70867728950e";
    let args = json!({ "ws": ws, "id": jid, "url": "linkedin.com/in/jrayner", "decision": "accept" });
    let no_edit = linked_in_decide(&e.model, &args, &caller, &|_, _| Ok(()), &|_, _| Ok(false)).unwrap_err();
    assert_eq!(no_edit.status, 403);
    let out = linked_in_decide(&e.model, &args, &caller, &|_, _| Ok(()), &|_, _| Ok(true)).unwrap();
    assert_eq!(out, json!({ "linkedin_url": "linkedin.com/in/jrayner" }));
    assert_eq!(e.one("select linkedin_url from $people where email = 'jonathan.rayner@fuzz.com'")["linkedin_url"], json!("linkedin.com/in/jrayner"));
    // Decided: asking again is refused.
    let again = linked_in_decide(&e.model, &args, &caller, &|_, _| Ok(()), &|_, _| Ok(true)).unwrap_err();
    assert_eq!(again.status, 409);
}

#[test]
fn workspace_links_erasure_and_dataset_deletion() {
    let Some(e) = env("links") else { return };
    let user = "2f8fad5b-d9cb-469f-a165-70867728950e";
    let (ws1, ws2) = ("3f8fad5b-d9cb-469f-a165-70867728950e", "4f8fad5b-d9cb-469f-a165-70867728950e");
    e.db.pg
        .exec_schema(&format!(
            "insert into auth.users (id, email, raw_user_meta_data) values ('{user}', 'owner@example.com', '{{}}');
             insert into public.workspaces (id, name, slug, created_by) values ('{ws1}', 'One', 'one', '{user}'), ('{ws2}', 'Two', 'two', '{user}');"
        ))
        .unwrap();
    let ds = e.import(
        "Links",
        &[
            person("link@linked.com", json!({ "full_name": "Lin Kim", "title": "Analyst", "company_name": "Linked", "company_domain": "linked.com", "country": "US" })),
            person("gone@erase.com", json!({ "full_name": "Gone Person", "company_name": "Erase", "company_domain": "erase.com", "phone": "+12128670123", "country": "US" })),
            person("gone2@erase.com", json!({ "full_name": "Gone Person", "company_name": "Erase", "company_domain": "erase.com", "country": "US" })),
        ],
    );
    let id = e.one("select id from $people where email = 'link@linked.com'")["id"].as_i64().unwrap();
    // As directory_add_to_leads() adds them, then stamp_keys() records the key and marks the shared fields as the
    // directory's.
    for w in [ws1, ws2] {
        e.pg(
            "insert into public.contacts (workspace_id, email, full_name, role, source) values ($1, 'link@linked.com', 'Lin Kim', 'Analyst', $2::jsonb)",
            &[json!(w), json!({ "kind": "directory", "person_id": id })],
        );
        stamp_keys(&e.db.pg, w, &[(id, "e:link@linked.com".into())]).unwrap();
    }
    let stamped = e.pg("select source ->> 'record_key' as k, enrichment -> 'role' ->> 'source' as s from public.contacts", &[]);
    assert!(stamped.iter().all(|r| r["k"] == json!("e:link@linked.com") && r["s"] == json!("directory")));
    let contact = |w: &str| e.pg("select id::text, role, phone, full_name, lead_score from public.contacts where workspace_id = $1", &[json!(w)]).remove(0);
    let c1 = contact(ws1)["id"].as_str().unwrap().to_string();
    let c2 = contact(ws2)["id"].as_str().unwrap().to_string();
    e.pg("update public.contacts set lead_score = 77 where id = $1", &[json!(c2)]);
    // (lead_score isn't a shared field: no change row.)
    assert!(e.pg("select 1 from public.directory_changes where record_key = 'e:link@linked.com'", &[]).is_empty());

    // Directory -> workspaces: a team edit reaches both contacts.
    e.change(ChangeInput { person_id: Some(id), ..edit("e:link@linked.com", "title", "Head of Data") });
    let r = e.apply();
    assert_eq!(r.contacts, 2);
    assert_eq!((contact(ws1)["role"].clone(), contact(ws2)["role"].clone(), contact(ws2)["lead_score"].clone()), (json!("Head of Data"), json!("Head of Data"), json!(77)));
    // Workspace -> directory -> the other workspace: a fix to the phone in workspace one.
    e.pg("update public.contacts set phone = '+14155550177' where id = $1", &[json!(c1)]);
    let ch = e.pg("select source, field, value, workspace_id::text as ws from public.directory_changes where record_key = 'e:link@linked.com' and source = 'workspace'", &[]);
    assert_eq!(ch.len(), 1);
    assert_eq!((ch[0]["field"].clone(), ch[0]["value"].clone(), ch[0]["ws"].clone()), (json!("phone"), json!("+14155550177"), json!(ws1)));
    e.apply();
    assert_eq!(e.one("select phone from $people where email = 'link@linked.com'")["phone"], json!("+14155550177"));
    assert_eq!(contact(ws2)["phone"], json!("+14155550177"));
    // Workspace two's own edit stays its own when the directory changes again; the team's edit (90) outranks a
    // workspace fix (80), so the directory keeps its title.
    e.pg("update public.contacts set role = 'Our own title' where id = $1", &[json!(c2)]);
    e.change(ChangeInput { person_id: Some(id), ..edit("e:link@linked.com", "full_name", "Lin K. Kim") });
    e.apply();
    assert_eq!((contact(ws2)["full_name"].clone(), contact(ws2)["role"].clone()), (json!("Lin K. Kim"), json!("Our own title")));
    assert_eq!(e.one("select title from $people where email = 'link@linked.com'")["title"], json!("Head of Data"));

    // Erasure: out of source rows, merged records, indexes, the search table, change rows and the review list.
    let gone = e.one("select id from $people where email = 'gone@erase.com'")["id"].as_i64().unwrap();
    e.change(ChangeInput { person_id: Some(gone), kind: "note".into(), field: None, ..edit("e:gone@erase.com", "", "Asked to be removed") });
    e.change(ChangeInput { person_id: Some(gone), ..edit("e:gone@erase.com", "title", "Leaving") });
    e.apply();
    assert_eq!(e.pg("select 1 from public.directory_match_candidates where a_key = 'e:gone@erase.com' or b_key = 'e:gone@erase.com'", &[]).len(), 1);
    assert_eq!(e.store.erase("gone@erase.com", &[]).unwrap(), 1);
    e.store.settled();
    assert_eq!(e.one("select count(*) as n from $people where email = 'gone@erase.com' or list_contains(other_emails, 'gone@erase.com')")["n"], json!(0));
    assert_eq!(e.one(&format!("select count(*) as n from {} where email = 'gone@erase.com' or person_id = {gone}", e.model.sources_sql(None)))["n"], json!(0));
    let index_files = lit_path(&e.store.root.join("index").join("**").join("*.parquet"));
    assert_eq!(e.one(&format!("select count(*) as n from read_parquet({index_files}, union_by_name = true) where id = {gone} or k in ('gone@erase.com', '+12128670123')"))["n"], json!(0));
    assert_eq!(e.one(&format!("select count(*) as n from {} where id = {gone}", e.model.search.sql()))["n"], json!(0));
    assert!(e.pg("select 1 from public.directory_changes where record_key = 'e:gone@erase.com' or person_id = $1", &[json!(gone)]).is_empty());
    assert!(e.pg("select 1 from public.directory_match_candidates where a_key = 'e:gone@erase.com' or b_key = 'e:gone@erase.com'", &[]).is_empty());
    assert_eq!(e.one("select count(*) as n from $people where email = 'gone2@erase.com'")["n"], json!(1));

    // Deleting a dataset: people only in it go (from the search table too); people also in another lose it.
    let other = e.import("Other", &[person("link@linked.com", json!({ "full_name": "Lin K. Kim" })), person("solo@other.com", json!({ "full_name": "Solo" }))]);
    assert_eq!(e.store.delete_dataset(&other).unwrap(), (1, 1));
    assert_eq!(e.one("select count(*) as n from $people where email = 'solo@other.com'")["n"], json!(0));
    assert_eq!(e.one(&format!("select count(*) as n from {} where email = 'solo@other.com'", e.model.search.sql()))["n"], json!(0));
    let lin = e.one("select dataset_ids, title from $people where email = 'link@linked.com'");
    assert_eq!((lin["dataset_ids"].clone(), lin["title"].clone()), (json!([ds]), json!("Head of Data")));
    assert!(!e.store.root.join("source").join(format!("ds={other}")).exists());
}
