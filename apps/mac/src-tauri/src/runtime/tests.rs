//! Two runtimes on one test cluster ("Macs" with their own databases and data folders), an in-process mDNS and a
//! local fake relay: a team started on one Mac, joined from the other, syncing both ways; the endpoints and the lease.

use std::sync::atomic::AtomicU32;

use super::*;
use crate::sync::cloud::fake::FakeRelay;
use crate::sync::lan::MemoryNetwork;
use crate::sync::testing::Macs;

fn scratch() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let d = std::env::temp_dir().join(format!("climbos-rt-data-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn config(dir: PathBuf, name: &str, person: &str, team: Option<&str>, net: &MemoryNetwork, relay: &str, events: Arc<Mutex<Vec<(String, Value)>>>) -> Config {
    Config {
        data_dir: dir,
        device_name: name.into(),
        version: "1.5.00".into(),
        platform: "test".into(),
        relay_url: Some(relay.into()),
        // A closed port: never the real sign-in service.
        auth_url: Some("http://127.0.0.1:9".into()),
        dev_user: Some(person.into()),
        dev_team: team.map(str::to_string),
        lan: true,
        mdns: Some(net.transport()),
        bind: "127.0.0.1".into(),
        open_browser: Arc::new(|_| Err("no browser in tests".into())),
        emit: Arc::new(move |t: &str, v: Value| events.lock().unwrap().push((t.into(), v))),
        window_event: Arc::new(|_| {}),
        notify: None,
        standby: false,
        on_lease: None,
    }
}

async fn count(rt: &Runtime, sql: &str) -> i64 {
    let c = rt.db.client().await.unwrap();
    store::int(&store::query_one(&c, sql, &[]).await.unwrap().unwrap(), "n")
}

async fn until(what: &str, mut check: impl FnMut() -> BoxFut<'static, bool>) {
    let t0 = std::time::Instant::now();
    while !check().await {
        assert!(t0.elapsed() < Duration::from_secs(20), "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

#[test]
fn a_team_started_on_one_mac_is_joined_from_another_and_syncs_both_ways() {
    let Some(m) = Macs::start_with(2, "create table public.rt_notes (id int primary key, body text)") else { return };
    let relay = FakeRelay::start();
    let net = MemoryNetwork::default();
    crate::rt::block_on(async {
        let (ea, eb) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])));
        let a = start(m.services[0].clone(), config(scratch(), "Mac A", "Ann <ann@example.com>", Some("start"), &net, &relay.url, ea.clone())).await.unwrap();
        let b = start(m.services[1].clone(), config(scratch(), "Mac B", "Bob <bob@example.com>", None, &net, &relay.url, eb.clone())).await.unwrap();
        assert_eq!(a.launch().step, "ready");
        assert!(a.is_started() && a.team().is_some() && b.team().is_none());
        assert!(ea.lock().unwrap().iter().any(|(t, v)| t == "launch" && v["step"] == "ready"));
        // team.json and device.json are written in the TypeScript's format.
        let saved: Value = serde_json::from_str(&std::fs::read_to_string(a.cfg.data_dir.join("team.json")).unwrap()).unwrap();
        assert_eq!(saved["deviceId"], json!(a.device_id));
        assert!(saved["teamKey"].as_str().is_some_and(|k| crypto::from_base64(k).unwrap().len() == 32));
        let keys: Value = serde_json::from_str(&std::fs::read_to_string(a.cfg.data_dir.join("local-keys.json")).unwrap()).unwrap();
        assert!(keys["secretKey"].as_str().unwrap().starts_with("sb_secret_"));

        // A writes; B joins with A's bundle and copies the team's data.
        let ca = a.db.client().await.unwrap();
        ca.batch_execute("insert into public.rt_notes values (1, 'from A')").await.unwrap();
        a.cloud.round().await.unwrap();
        b.join_team(bundle_of(&a.team().unwrap(), &a.relay_url())).await.unwrap();
        assert_eq!(count(&b, "select count(*)::int as n from public.rt_notes").await, 1);
        assert_eq!(b.lan.teammates().len(), 1);

        // B writes: the sync loop (LISTEN, the 3-second tick) brings it to A over the network.
        let cb = b.db.client().await.unwrap();
        cb.batch_execute("insert into public.rt_notes values (2, 'from B')").await.unwrap();
        let a2 = a.clone();
        until("B's note on A", move || {
            let a = a2.clone();
            Box::pin(async move { count(&a, "select count(*)::int as n from public.rt_notes").await == 2 })
        })
        .await;

        // The endpoints, as Ann (A's Owner).
        let ann = a.person_caller();
        assert!(ann.signed_in());
        let (s, devices) = a.local_api("GET", "/__climbos/devices", &Value::Null, &ann).await.unwrap();
        assert_eq!(s, 200);
        assert_eq!(devices["canManage"], true);
        assert_eq!(devices["devices"].as_array().unwrap().len(), 2);
        let (s, sync) = a.local_api("GET", "/__climbos/sync", &Value::Null, &ann).await.unwrap();
        assert_eq!((s, sync["teammates"].clone(), sync["isSender"].clone()), (200, json!(1), json!(true)));
        let (s, status) = a.local_api("GET", "/__climbos/sync/status", &Value::Null, &ann).await.unwrap();
        assert_eq!(s, 200);
        assert_eq!(status["macs"].as_array().unwrap().len(), 2);
        assert_eq!(status["network"]["nearby"], 1);
        let (s, _) = a.local_api("POST", "/__climbos/sync/pause", &json!({ "for": "1h" }), &ann).await.unwrap();
        assert_eq!(s, 200);
        assert!(a.center.get().unwrap().paused());
        a.local_api("POST", "/__climbos/sync/resume", &json!({}), &ann).await.unwrap();
        assert!(!a.center.get().unwrap().paused());
        assert_eq!(a.local_api("GET", "/__climbos/sync", &Value::Null, &Caller { role: "anon".into(), claims: json!({}) }).await.unwrap().0, 401);
        assert!(a.local_api("GET", "/__climbos/other", &Value::Null, &ann).await.is_none());

        // The sending Mac holds the lease; choosing B moves it.
        assert!(a.lease_tick().await);
        assert!(!b.lease_tick().await);
        let (s, _) = a.local_api("POST", "/__climbos/devices/sender", &json!({ "deviceId": b.device_id }), &ann).await.unwrap();
        assert_eq!(s, 200);
        assert!(!a.lease_tick().await);
        let b2 = b.clone();
        until("B to see it sends", move || {
            let b = b2.clone();
            Box::pin(async move {
                b.refresh_sync_facts().await;
                b.is_sender.load(Ordering::SeqCst)
            })
        })
        .await;
        // The lease A held runs out first (a minute); B is the preferred holder meanwhile.
        assert_eq!(relay.store.lock().unwrap().meta.get("lease_holder").map(String::as_str), Some(a.device_id.as_str()));

        let st = a.status();
        assert_eq!(st["relayTeam"]["teamId"], json!(a.team().unwrap().team_id));
        assert_eq!(st["user"]["email"], "ann@example.com");
        a.stop();
        b.stop();
    });
}

/// G43: Ann (the Owner) removes Carl. The team's key and relay token change; Bob's Mac takes the new key and keeps
/// syncing; Carl's Mac learns it was removed and schedules the erase. A notice signed by someone who isn't an Owner or
/// Admin, and a relay outage, erase nothing.
#[test]
fn removing_someone_changes_the_team_key_and_their_mac_erases_the_team() {
    let Some(m) = Macs::start_with(3, "create table public.rt_notes (id int primary key, body text)") else { return };
    let relay = FakeRelay::start();
    let net = MemoryNetwork::default();
    crate::rt::block_on(async {
        let ev = || Arc::new(Mutex::new(vec![]));
        let a = start(m.services[0].clone(), config(scratch(), "Mac A", "Ann <ann@example.com>", Some("start"), &net, &relay.url, ev())).await.unwrap();
        let b = start(m.services[1].clone(), config(scratch(), "Mac B", "Bob <bob@example.com>", None, &net, &relay.url, ev())).await.unwrap();
        let c = start(m.services[2].clone(), config(scratch(), "Mac C", "Carl <carl@example.com>", None, &net, &relay.url, ev())).await.unwrap();
        a.cloud.round().await.unwrap();
        b.join_team(bundle_of(&a.team().unwrap(), &a.relay_url())).await.unwrap();
        c.join_team(bundle_of(&a.team().unwrap(), &a.relay_url())).await.unwrap();
        for rt in [&a, &b, &c] {
            rt.publish_keys().await;
        }
        // Every Mac knows every Mac's keys, and Ann is the Owner everywhere (each test database admitted its own first
        // person as Owner: Bob and Carl are Members here).
        for rt in [a.clone(), b.clone(), c.clone()] {
            let w = rt.clone();
            until("everyone's keys everywhere", move || {
                let rt = w.clone();
                Box::pin(async move { count(&rt, "select count(*)::int as n from climbos_team.device_keys").await == 3 && count(&rt, "select count(*)::int as n from auth.users where email = 'ann@example.com'").await == 1 })
            })
            .await;
            let cl = rt.db.client().await.unwrap();
            cl.batch_execute(
                "update public.team_members set role = case when user_id = (select id from auth.users where email = 'ann@example.com') then 'owner' else 'member' end
                  where user_id in (select id from auth.users where email in ('ann@example.com', 'bob@example.com', 'carl@example.com'))",
            )
            .await
            .unwrap();
        }
        let old_team = a.team().unwrap();
        let old_hash = rotation::token_hash(&old_team.team_id, &old_team.team_key).unwrap();

        // A notice signed by Bob (a Member) saying Carl was removed: Carl's Mac ignores it.
        let rows = rotation::rows(&b.db.client().await.unwrap()).await.unwrap();
        let forged = rotation::plan(&Team { device_id: b.device_id.clone(), ..old_team.clone() }, b.keys.as_ref().unwrap(), "bob@example.com", &rows, "carl@example.com", now_ms()).unwrap();
        c.handle_rotation(&forged.rotation.to_text()).await;
        assert!(!c.was_removed());
        assert!(!wipe::pending(&c.cfg.data_dir));

        // A relay outage: nothing is erased, nothing changes.
        relay.store.lock().unwrap().fail_with = Some(503);
        assert!(c.cloud.round().await.is_err());
        c.after_round().await;
        assert!(!c.was_removed() && c.team().unwrap().key_epoch == 0);
        // Ann can't change the key while the relay is down: it waits, and goes through once it's back.
        assert!(a.rotate_after_removal("carl@example.com").await.is_err());
        assert_eq!(rotation::pending(&a.cfg.data_dir).as_deref(), Some("carl@example.com"));
        assert_eq!(a.team().unwrap().key_epoch, 0);
        relay.store.lock().unwrap().fail_with = None;

        // Ann removes Carl.
        a.rotate_after_removal("carl@example.com").await.unwrap();
        assert_eq!(rotation::pending(&a.cfg.data_dir), None);
        let new_team = a.team().unwrap();
        assert_eq!(new_team.key_epoch, 1);
        assert_ne!(new_team.team_key, old_team.team_key);
        {
            let st = relay.store.lock().unwrap();
            assert_eq!(st.token_hash.as_deref(), Some(rotation::token_hash(&new_team.team_id, &new_team.team_key).unwrap().as_str()));
            assert!(st.retired.contains_key(&old_hash));
        }
        // The relay refuses the old token for anything but the record: no changes pulled.
        {
            let mut st = relay.store.lock().unwrap();
            let old_token = crypto::relay_token(&old_team.team_id, &old_team.team_key).unwrap();
            let (s, v) = crate::sync::cloud::fake::answer(&mut st, "POST", &format!("/v1/teams/{}/pull", crypto::team_tag(&old_team.team_id)), Some(&format!("Bearer {old_token}")), "{}");
            assert_eq!(s, 410);
            assert!(v.get("changes").is_none() && v["rotated"].as_str().is_some());
        }

        // Bob's Mac takes the new key at its next round and keeps syncing with Ann's both ways.
        let b2 = b.clone();
        until("Bob's Mac on the new key", move || {
            let b = b2.clone();
            Box::pin(async move {
                let _ = b.cloud.round().await;
                b.after_round().await;
                b.team().is_some_and(|t| t.key_epoch == 1)
            })
        })
        .await;
        assert_eq!(b.team().unwrap().team_key, new_team.team_key);
        a.db.client().await.unwrap().batch_execute("insert into public.rt_notes values (10, 'after the change')").await.unwrap();
        a.cloud.round().await.unwrap();
        b.cloud.round().await.unwrap();
        assert_eq!(count(&b, "select count(*)::int as n from public.rt_notes where id = 10").await, 1);
        b.db.client().await.unwrap().batch_execute("insert into public.rt_notes values (11, 'Bob after')").await.unwrap();
        b.cloud.round().await.unwrap();
        a.cloud.round().await.unwrap();
        assert_eq!(count(&a, "select count(*)::int as n from public.rt_notes where id = 11").await, 1);

        // Carl's Mac learns it was removed (from the relay, or Bob's or Ann's Mac on the network): sync stops and the erase
        // waits for the restart.
        let c2 = c.clone();
        until("Carl's Mac to learn it was removed", move || {
            let c = c2.clone();
            Box::pin(async move {
                let _ = c.cloud.round().await;
                c.after_round().await;
                c.was_removed()
            })
        })
        .await;
        assert!(wipe::pending(&c.cfg.data_dir));
        let n = wipe::notice(&c.cfg.data_dir).unwrap();
        assert_eq!((n.by_email.as_str(), n.epoch, n.erased), ("ann@example.com", 1, false));
        assert_eq!(count(&c, "select count(*)::int as n from public.rt_notes where id = 10").await, 0, "nothing sealed with the new key reached Carl");
        assert_eq!(c.launch().removed.as_ref().map(|r| r["title"].clone()), Some(json!("You were removed from your team")));
        // The restart's erase (postgres.rs runs it before the database opens).
        let erased = wipe::run_pending(&c.cfg.data_dir).unwrap();
        assert!(erased.failed.is_empty());
        assert!(!c.cfg.data_dir.join("team.json").exists() && !c.cfg.data_dir.join("device-keys.json").exists());
        assert!(wipe::notice(&c.cfg.data_dir).unwrap().erased);
        // Bob's Mac was never told it was removed.
        assert!(!b.was_removed() && !wipe::pending(&b.cfg.data_dir));

        a.stop();
        b.stop();
        c.stop();
    });
}
