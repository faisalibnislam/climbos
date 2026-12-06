//! Per-field merge, conflicts and the pruned change log (G44, G45) between several Macs, one of them on an earlier
//! version (whole rows, last writer wins, no `cols` or `prev`: `old_apply` and `as_old` below are 1.5.09's rules).

use serde_json::{json, Map, Value};
use tokio_postgres::Client;

use super::cloud::fake::FakeRelay;
use super::cloud::CloudRelay;
use super::crypto::{self, Team};
use super::store::{self, Change};
use super::testing::Macs;

const TABLE: &str = "create table public.merge_items (id int primary key, name text, phone text, note text, tags jsonb, updated_at timestamptz default now())";
const IDS: [&str; 4] = ["aaaa000000000001", "bbbb000000000002", "cccc000000000003", "dddd000000000004"];

async fn clients(m: &Macs, n: usize) -> Vec<deadpool_postgres::Object> {
    let mut out = Vec::new();
    for (i, id) in IDS.iter().enumerate().take(n) {
        let c = m.services[i].client().await.unwrap();
        store::install(&c, id).await.unwrap();
        store::reset_log(&c).await.unwrap();
        out.push(c);
    }
    out
}

/// What `to` hasn't seen of `from`'s log.
async fn missing(from: &Client, to: &Client) -> Vec<Change> {
    let v = store::my_vector(to).await.unwrap();
    store::changes_since(from, &v, 100_000).await.unwrap().0
}

/// One pull, as a 1.5.10 Mac does it.
async fn pull(from: &Client, to: &Client) -> store::Applied {
    let chs = missing(from, to).await;
    store::apply_changes_counted(to, &chs).await.unwrap()
}

/// A change as a Mac on 1.5.09 sends it, and as it reads one (it ignores `cols` and `prev`).
fn as_old(ch: &Change) -> Change {
    Change { cols: None, prev: None, ..ch.clone() }
}

/// 1.5.09's apply: whole rows, newest HLC wins.
async fn old_apply(c: &Client, changes: &[Change]) {
    let tables: std::collections::HashMap<String, store::TableInfo> = store::synced_tables(c).await.unwrap().into_iter().map(|t| (t.name.clone(), t)).collect();
    let mut sorted: Vec<&Change> = changes.iter().collect();
    sorted.sort_by(|a, b| a.hlc.cmp(&b.hlc));
    c.batch_execute("begin; set local session_replication_role = replica").await.unwrap();
    for ch in sorted {
        let logged = store::query(
            c,
            "insert into climbos_sync.changes (hlc, origin, tbl, pk, op, row) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb) on conflict (origin, hlc) do nothing returning seq",
            &[store::p(&ch.hlc), store::p(&ch.origin), store::p(&ch.tbl), store::p(ch.pk.to_string()), store::p(&ch.op), ch.row.as_ref().map(Value::to_string)],
        )
        .await
        .unwrap();
        store::execute(c, "insert into climbos_sync.received (origin, hlc) values ($1, $2) on conflict (origin) do update set hlc = greatest(climbos_sync.received.hlc, excluded.hlc)", &[store::p(&ch.origin), store::p(&ch.hlc)]).await.unwrap();
        store::execute(c, "select climbos_sync.observe_hlc($1)", &[store::p(&ch.hlc)]).await.unwrap();
        let Some(t) = tables.get(&ch.tbl) else { continue };
        if logged.is_empty() || store::version_of(c, &ch.tbl, &ch.pk).await.unwrap().is_some_and(|v| v >= ch.hlc) {
            continue;
        }
        store::write_row(c, t, ch).await.unwrap();
        store::set_version(c, ch).await.unwrap();
    }
    c.batch_execute("commit").await.unwrap();
}

/// One pull by the Mac on 1.5.09 (`to`).
async fn old_pull(from: &Client, to: &Client) {
    let chs: Vec<Change> = missing(from, to).await.iter().map(as_old).collect();
    old_apply(to, &chs).await;
}

/// One pull from the Mac on 1.5.09 (`from`): its changes carry neither `cols` nor `prev`.
async fn pull_from_old(from: &Client, to: &Client) {
    let chs: Vec<Change> = missing(from, to).await.iter().map(as_old).collect();
    store::apply_changes(to, &chs).await.unwrap();
}

/// A few milliseconds, so the next change's HLC is later on any Mac.
async fn tick() {
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
}

async fn rows(c: &Client) -> Value {
    let r = store::query_one(c, "select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'phone', phone, 'note', note, 'tags', tags) order by id), '[]') as r from public.merge_items", &[]).await.unwrap().unwrap();
    r["r"].clone()
}

async fn conflicts(c: &Client) -> Vec<Map<String, Value>> {
    store::query(c, "select col, kept, lost, side from climbos_sync.conflicts where resolved_at is null order by col", &[]).await.unwrap()
}

async fn count(c: &Client, sql: &str) -> i64 {
    store::int(&store::query_one(c, sql, &[]).await.unwrap().unwrap(), "n")
}

#[test]
fn edits_of_different_fields_made_at_the_same_time_both_stay() {
    let Some(m) = Macs::start_with(2, TABLE) else { return };
    tauri::async_runtime::block_on(async {
        let c = clients(&m, 2).await;
        let (a, b) = (&c[0], &c[1]);
        a.batch_execute("insert into public.merge_items (id, name, phone, note) values (1, 'Ada', '111', 'first')").await.unwrap();
        pull(a, b).await;

        // Offline at once: A renames, B changes the phone and the tags.
        a.batch_execute("update public.merge_items set name = 'Ada Lovelace', updated_at = now() where id = 1").await.unwrap();
        b.batch_execute("update public.merge_items set phone = '222', tags = '[\"vip\"]', updated_at = now() where id = 1").await.unwrap();
        // Each update sent only what it changed (and the whole row for earlier versions).
        let sent = missing(a, b).await;
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].cols.as_deref(), Some(&["name".to_string(), "updated_at".to_string()][..]));
        assert!(sent[0].prev.is_some());
        assert_eq!(sent[0].row.as_ref().unwrap()["phone"], json!("111"));

        let ab = pull(a, b).await;
        let ba = pull(b, a).await;
        assert_eq!((ab.written, ba.written), (1, 1));
        let want = json!([{ "id": 1, "name": "Ada Lovelace", "phone": "222", "note": "first", "tags": ["vip"] }]);
        assert_eq!(rows(a).await, want);
        assert_eq!(rows(b).await, want);
        // updated_at changed on both sides: merged, never a conflict.
        assert!(conflicts(a).await.is_empty() && conflicts(b).await.is_empty());

        // Edits one after the other (B saw A's) are never conflicts either.
        a.batch_execute("update public.merge_items set note = 'second' where id = 1").await.unwrap();
        pull(a, b).await;
        b.batch_execute("update public.merge_items set note = 'third' where id = 1").await.unwrap();
        pull(b, a).await;
        assert_eq!(rows(a).await[0]["note"], json!("third"));
        assert!(conflicts(a).await.is_empty() && conflicts(b).await.is_empty());

        // A delete still wins over an older edit, and a row that comes back is whole.
        a.batch_execute("delete from public.merge_items where id = 1").await.unwrap();
        pull(a, b).await;
        assert_eq!(rows(b).await, json!([]));
    });
}

#[test]
fn the_same_field_edited_at_the_same_time_keeps_the_newer_and_shows_the_other() {
    let Some(m) = Macs::start_with(3, TABLE) else { return };
    tauri::async_runtime::block_on(async {
        let c = clients(&m, 3).await;
        let (a, b, d) = (&c[0], &c[1], &c[2]);
        a.batch_execute("insert into public.merge_items (id, name, note) values (1, 'Ada', 'start')").await.unwrap();
        pull(a, b).await;
        pull(a, d).await;

        a.batch_execute("update public.merge_items set note = 'from a' where id = 1").await.unwrap();
        tick().await;
        b.batch_execute("update public.merge_items set note = 'from b' where id = 1").await.unwrap();
        // A third Mac gets both, B's first.
        pull(b, d).await;
        let ad = pull(a, d).await;
        assert_eq!(ad.conflicts, 1);
        pull(a, b).await;
        pull(b, a).await;
        for x in [a, b, d] {
            assert_eq!(rows(x).await[0]["note"], json!("from b"));
        }
        // A: its edit was replaced. B: A's didn't apply. Both kept, with the other value.
        let ka = conflicts(a).await;
        assert_eq!(ka.len(), 1);
        assert_eq!((ka[0]["col"].clone(), ka[0]["kept"].clone(), ka[0]["lost"].clone(), ka[0]["side"].clone()), (json!("note"), json!("from b"), json!("from a"), json!("theirs")));
        let kb = conflicts(b).await;
        assert_eq!((kb[0]["lost"].clone(), kb[0]["side"].clone()), (json!("from a"), json!("mine")));
        assert_eq!(conflicts(d).await[0]["lost"], json!("from a"));

        // "Use overwritten" on A: an ordinary edit that wins everywhere, with no new conflict.
        let pk = json!({ "id": 1 });
        assert!(store::set_field(a, "public.merge_items", &pk, "note", &json!("from a")).await.unwrap());
        pull(a, b).await;
        pull(a, d).await;
        for x in [a, b, d] {
            assert_eq!(rows(x).await[0]["note"], json!("from a"));
            assert_eq!(conflicts(x).await.len(), 1, "no new conflict");
        }
    });
}

#[test]
fn a_mac_on_the_previous_version_ends_up_with_the_same_rows() {
    let Some(m) = Macs::start_with(3, TABLE) else { return };
    tauri::async_runtime::block_on(async {
        let c = clients(&m, 3).await;
        // A and B on 1.5.10, O on 1.5.09.
        let (a, b, o) = (&c[0], &c[1], &c[2]);
        a.batch_execute("insert into public.merge_items (id, name, phone) values (1, 'Ada', '111'), (2, 'Bo', '333')").await.unwrap();
        pull(a, b).await;
        old_pull(a, o).await;

        // Row 1: O's edit is the newer. Row 2: A's edit is the newer.
        a.batch_execute("update public.merge_items set name = 'Ada L' where id = 1").await.unwrap();
        tick().await;
        o.batch_execute("update public.merge_items set phone = '222' where id = 1").await.unwrap();
        o.batch_execute("update public.merge_items set phone = '444' where id = 2").await.unwrap();
        tick().await;
        a.batch_execute("update public.merge_items set name = 'Bo B' where id = 2").await.unwrap();

        // Everyone pulls from everyone, twice (the merged rows sent after a merge travel too).
        for _ in 0..2 {
            pull_from_old(o, a).await;
            pull(a, b).await;
            pull_from_old(o, b).await;
            pull(b, a).await;
            old_pull(a, o).await;
            old_pull(b, o).await;
        }
        let (ra, rb, ro) = (rows(a).await, rows(b).await, rows(o).await);
        assert_eq!(ra, rb);
        assert_eq!(ra, ro, "the Mac on 1.5.09 has the same rows");
        // Row 2: A's newer edit and O's older one both stay (A merged and sent the merged row; O writes it whole).
        assert_eq!((ra[1]["name"].clone(), ra[1]["phone"].clone()), (json!("Bo B"), json!("444")));
        // Row 1: O's whole row is newer and carries the old name, so it wins as it did before 1.5.10; A's rename
        // isn't lost silently: it's kept to put back.
        assert_eq!((ra[0]["name"].clone(), ra[0]["phone"].clone()), (json!("Ada"), json!("222")));
        let ka = conflicts(a).await;
        assert!(ka.iter().any(|k| k["col"] == json!("name") && k["lost"] == json!("Ada L") && k["side"] == json!("theirs")), "{ka:?}");
    });
}

#[test]
fn pruning_drops_replaced_changes_and_a_new_mac_still_gets_everything() {
    let Some(m) = Macs::start_with(3, TABLE) else { return };
    tauri::async_runtime::block_on(async {
        let c = clients(&m, 3).await;
        let (a, b, late) = (&c[0], &c[1], &c[2]);
        a.batch_execute("insert into public.merge_items (id, name, phone, note) select g, 'n' || g, 'p' || g, 'x' from generate_series(1, 20) g").await.unwrap();
        for i in 0..5 {
            a.batch_execute(&format!("update public.merge_items set note = 'note {i}'")).await.unwrap();
        }
        a.batch_execute("update public.merge_items set phone = 'new' where id <= 5; delete from public.merge_items where id = 20").await.unwrap();
        pull(a, b).await;
        b.batch_execute("update public.merge_items set name = 'by b' where id = 1").await.unwrap();
        pull(b, a).await;
        let before = count(a, "select count(*)::int as n from climbos_sync.changes").await;
        assert_eq!(before, 20 + 100 + 5 + 1 + 1);

        let p = store::prune(a).await.unwrap();
        // Per record: the insert (name), the last note and phone edits, B's rename, the deletion.
        let after = count(a, "select count(*)::int as n from climbos_sync.changes").await;
        assert_eq!(p.dropped as i64, before - after);
        assert!(after <= 20 + 20 + 5 + 1, "{after}");
        // Pruned again: nothing more, and the relay queue has every dropped change.
        assert_eq!(store::prune(a).await.unwrap().dropped, 0);
        assert_eq!(count(a, "select count(*)::int as n from climbos_sync.pruned").await, p.dropped as i64);
        // Nothing comes back from B for what was dropped.
        assert_eq!(missing(b, a).await.len(), 0);

        // A Mac joining now receives every record whole from the pruned log.
        pull(a, late).await;
        assert_eq!(rows(late).await, rows(a).await);
        assert_eq!(rows(late).await.as_array().unwrap().len(), 19);
    });
}

#[test]
fn an_erasure_leaves_no_old_version_in_the_change_log_or_on_the_relay() {
    let Some(m) = Macs::start_with(2, TABLE) else { return };
    let relay = FakeRelay::start();
    tauri::async_runtime::block_on(async {
        let c = clients(&m, 2).await;
        let (a, b) = (&c[0], &c[1]);
        let team = crypto::new_team(IDS[0], "c", "u", None);
        let cloud = |i: usize| {
            let t = Team { device_id: IDS[i].to_string(), ..team.clone() };
            let url = relay.url.clone();
            CloudRelay::new(m.services[i].clone(), std::sync::Arc::new(move || Some(t.clone())), std::sync::Arc::new(move || url.clone()))
        };
        let (ca, cb) = (cloud(0), cloud(1));
        ca.install().await.unwrap();
        cb.install().await.unwrap();

        a.batch_execute("insert into public.merge_items (id, name, phone, note) values (1, 'Jane Doe', '555-0101', 'jane@example.com'), (2, 'Keep', '1', 'k')").await.unwrap();
        a.batch_execute("update public.merge_items set note = 'met jane@example.com' where id = 1").await.unwrap();
        ca.round().await.unwrap();
        cb.round().await.unwrap();
        assert_eq!(relay.store.lock().unwrap().changes.len(), 3);

        // The erasure (erase_contact marks its transaction).
        a.batch_execute("begin; set local climbos.erasing = 'on'; update public.merge_items set name = 'erased', phone = null, note = null where id = 1; commit").await.unwrap();
        assert_eq!(count(a, "select count(*)::int as n from climbos_sync.scrub").await, 1);
        let p = store::scrub_only(a).await.unwrap();
        assert_eq!(p.scrubbed, 1);
        let log = store::query_one(a, "select string_agg(row::text, ' ') as t, count(*)::int as n from climbos_sync.changes where pk = '{\"id\": 1}'", &[]).await.unwrap().unwrap();
        assert_eq!(store::int(&log, "n"), 1);
        assert!(!store::text(&log, "t").unwrap_or_default().contains("jane"), "no erased value left in the log");

        // The next round sends the fresh version and drops the old ones from the relay.
        ca.round().await.unwrap();
        let held: Vec<String> = relay.store.lock().unwrap().changes.iter().map(|s| s.hlc.clone()).collect();
        assert_eq!(held.len(), 2, "row 2 and the fresh version of row 1");
        assert_eq!(count(a, "select count(*)::int as n from climbos_sync.pruned").await, 0);
        // B takes the erased row; its own prune then drops its old versions too.
        cb.round().await.unwrap();
        assert_eq!(rows(b).await[0], json!({ "id": 1, "name": "erased", "phone": null, "note": null, "tags": null }));
        store::prune(b).await.unwrap();
        let blog = store::query_one(b, "select string_agg(coalesce(row::text, ''), ' ') as t from climbos_sync.changes where pk = '{\"id\": 1}'", &[]).await.unwrap().unwrap();
        assert!(!store::text(&blog, "t").unwrap_or_default().contains("jane"));

        // A relay from before `prune` (404): the round still succeeds and the queue waits.
        relay.store.lock().unwrap().no_prune = true;
        a.batch_execute("update public.merge_items set note = 'a' where id = 2; update public.merge_items set note = 'b' where id = 2").await.unwrap();
        ca.round().await.unwrap();
        store::prune(a).await.unwrap();
        ca.round().await.unwrap();
        assert!(ca.facts().last_error.is_none());
        assert!(count(a, "select count(*)::int as n from climbos_sync.pruned").await > 0);
    });
}

/// 1.5.10 ran the whole sync DDL on every launch while the job runner was already writing, and the two deadlocked
/// ("Couldn't set up team sync: deadlock detected"). Setting up again now skips the DDL when it's current, and an
/// upgrade waits for writers (or retries) instead of failing.
#[test]
fn setting_up_sync_while_jobs_write_does_not_deadlock() {
    let Some(m) = Macs::start_with(1, TABLE) else { return };
    tauri::async_runtime::block_on(async {
        let c = m.services[0].client().await.unwrap();
        store::install(&c, IDS[0]).await.unwrap();
        let hash = store::query_one(&c, "select schema_hash from climbos_sync.meta where id = 1", &[]).await.unwrap().unwrap();
        assert_eq!(store::text(&hash, "schema_hash").as_deref(), Some(store::schema_hash().as_str()));

        // A job's open transaction that has written (so it holds the capture trigger's locks).
        let w = m.services[0].client().await.unwrap();
        w.batch_execute("begin; insert into public.merge_items (id, name) values (1, 'Ada')").await.unwrap();
        // Current schema: setting up doesn't wait for it at all.
        let quick = tokio::time::timeout(std::time::Duration::from_secs(5), store::install(&c, IDS[0])).await;
        assert!(matches!(quick, Ok(Ok(()))), "set-up with a current schema waited on a writer: {quick:?}");

        // An upgrade (older schema recorded) while writers keep going: it finishes once they let go.
        c.batch_execute("update climbos_sync.meta set schema_hash = 'older'").await.unwrap();
        let writer = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            w.batch_execute("insert into public.merge_items (id, name) values (2, 'Grace'); commit").await.unwrap();
            for i in 3..40 {
                w.batch_execute(&format!("insert into public.merge_items (id, name) values ({i}, 'n{i}')")).await.unwrap();
            }
        });
        store::install(&c, IDS[0]).await.unwrap();
        writer.await.unwrap();
        let n = store::query_one(&c, "select count(*)::int as n from public.merge_items", &[]).await.unwrap().unwrap();
        assert_eq!(store::int(&n, "n"), 39);
        let hash = store::query_one(&c, "select schema_hash from climbos_sync.meta where id = 1", &[]).await.unwrap().unwrap();
        assert_eq!(store::text(&hash, "schema_hash").as_deref(), Some(store::schema_hash().as_str()));
    });
}
