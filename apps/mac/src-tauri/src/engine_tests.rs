//! The cloud engine: only cloud work is registered, its team bundle and data folder are checked, and on a test cluster
//! with a fake relay it joins the team as a cloud device, syncs, takes the sending lease only while no Mac holds it,
//! and gives it back when the Mac asks again.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, Ordering};

use super::*;
use crate::sync::cloud::fake::FakeRelay;
use crate::sync::crypto;
use crate::sync::testing::Macs;

fn scratch() -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let d = std::env::temp_dir().join(format!("climbos-engine-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn team() -> Team {
    crypto::new_team(&crypto::new_device_id(), &crypto::to_base64(&crypto::random_bytes(32)), "unsub-secret", Some("http://127.0.0.1:9"))
}

#[test]
fn only_cloud_work_is_registered() {
    let r = registry();
    let kinds: HashSet<&str> = r.tasks.keys().map(String::as_str).collect();
    assert_eq!(kinds, ENGINE_KINDS.iter().copied().collect::<HashSet<_>>(), "every engine kind is one of the app's tasks, and nothing else");
    assert!(!r.crontab.is_empty());
    for line in &r.crontab {
        assert!(cron_kind(line).is_some_and(|k| ENGINE_KINDS.contains(&k)), "{line}");
    }
    assert!(r.crontab.iter().any(|l| cron_kind(l) == Some("outreach_tick")));
    // Directory, enrichment and paid lookups, local AI, site work and imports wait for a Mac.
    for k in ENGINE_KINDS {
        for no in ["directory", "enrich", "lookup", "lead", "intel", "model", "embed", "site_", "import", "scan", "rank"] {
            assert!(!k.contains(no), "{k} is not cloud work");
        }
    }
    // The app has more kinds than the engine runs; those stay with the Macs.
    assert!(crate::tasks::TASKS.len() > ENGINE_KINDS.len());
}

#[test]
fn the_team_bundle_is_checked() {
    let t = team();
    let text = serde_json::to_string(&t).unwrap();
    assert_eq!(parse_team(&text).unwrap().device_id, t.device_id);
    assert!(parse_team("not json").is_err());
    let mut bad = serde_json::to_value(&t).unwrap();
    bad["deviceId"] = json!("../../etc");
    assert!(parse_team(&bad.to_string()).unwrap_err().contains("device id"));
    let mut bad = serde_json::to_value(&t).unwrap();
    bad["teamKey"] = json!(crypto::to_base64(&[1u8; 16]));
    assert!(parse_team(&bad.to_string()).unwrap_err().contains("32 bytes"));
    let mut bad = serde_json::to_value(&t).unwrap();
    bad["unsubscribeSecret"] = json!("");
    assert!(parse_team(&bad.to_string()).is_err());

    let env: HashMap<&str, String> = HashMap::from([("CLIMBOS_TEAM_JSON", text), ("CLIMBOS_DATA_DIR", "/tmp/x".into()), ("CLIMBOS_RELAY_URL", "http://127.0.0.1:1".into())]);
    let s = settings_from(&|k| env.get(k).cloned()).unwrap();
    assert_eq!((s.data_dir, s.device_name.as_str(), s.relay_url.as_deref()), (PathBuf::from("/tmp/x"), DEFAULT_NAME, Some("http://127.0.0.1:1")));
    let err = settings_from(&|_| None).unwrap_err();
    assert!(err.contains("CLIMBOS_TEAM_JSON") && err.contains("docs/cloud-engine.md"));
}

#[test]
fn the_data_folder_belongs_to_one_team_and_one_device() {
    let dir = scratch();
    let t = team();
    std::fs::write(dir.join("local-keys.json"), r#"{"secretKey":"sb_secret_own","connectionsKey":"old"}"#).unwrap();
    prepare_data_dir(&dir, &t).unwrap();
    prepare_data_dir(&dir, &t).unwrap();
    let keys: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("local-keys.json")).unwrap()).unwrap();
    assert_eq!((keys["secretKey"].as_str(), keys["connectionsKey"].as_str(), keys["unsubscribeSecret"].as_str()), (Some("sb_secret_own"), Some(t.connections_key.as_str()), Some("unsub-secret")));
    let device: Value = serde_json::from_str(&std::fs::read_to_string(dir.join("device.json")).unwrap()).unwrap();
    assert_eq!(device["deviceId"], json!(t.device_id));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir.join("team.json")).unwrap().permissions().mode() & 0o777, 0o600);
    }
    assert!(prepare_data_dir(&dir, &team()).unwrap_err().contains("another team"));
    let mut other_device = t.clone();
    other_device.device_id = crypto::new_device_id();
    assert!(prepare_data_dir(&dir, &other_device).unwrap_err().contains("another cloud device"));
}

fn mac_config(dir: PathBuf, relay: &str) -> Config {
    Config {
        data_dir: dir,
        device_name: "Mac A".into(),
        version: "1.5.00".into(),
        platform: "test".into(),
        relay_url: Some(relay.into()),
        // A closed port: never the real sign-in service.
        auth_url: Some("http://127.0.0.1:9".into()),
        dev_user: Some("Ann <ann@example.com>".into()),
        dev_team: Some("start".into()),
        lan: false,
        mdns: None,
        bind: "127.0.0.1".into(),
        open_browser: Arc::new(|_| Err("no browser in tests".into())),
        emit: Arc::new(|_, _| {}),
        window_event: Arc::new(|_| {}),
        notify: None,
        standby: false,
        on_lease: None,
    }
}

async fn until(what: &str, mut check: impl FnMut() -> crate::account::core::BoxFut<'static, bool>) {
    let t0 = std::time::Instant::now();
    while !check().await {
        assert!(t0.elapsed() < Duration::from_secs(30), "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
}

async fn query(db: &Service, sql: &str) -> Vec<serde_json::Map<String, Value>> {
    let c = db.client().await.unwrap();
    crate::sync::store::query(&c, sql, &[]).await.unwrap()
}

#[test]
fn the_cloud_engine_joins_syncs_and_sends_only_while_no_mac_does() {
    let Some(m) = Macs::start_with(2, "create table public.engine_notes (id int primary key, body text)") else { return };
    let relay = FakeRelay::start();
    crate::rt::block_on(async {
        // Mac A starts the team and makes the cloud device's bundle, as Admin › Devices › Set up cloud sending does.
        let a = runtime::start(m.services[0].clone(), mac_config(scratch(), &relay.url)).await.unwrap();
        let ann = a.person_caller();
        let (s, out) = a.local_api("POST", "/__climbos/devices/cloud-setup", &json!({}), &ann).await.unwrap();
        assert_eq!(s, 200);
        let bundle = out["teamJson"].as_str().unwrap().to_string();
        let dir = scratch();
        let env: HashMap<&str, String> = HashMap::from([("CLIMBOS_TEAM_JSON", bundle), ("CLIMBOS_DATA_DIR", dir.display().to_string())]);
        let settings = settings_from(&|k| env.get(k).cloned()).unwrap();
        let cloud_id = settings.team.device_id.clone();
        assert_ne!(cloud_id, a.team().unwrap().device_id);
        assert_eq!(settings.team.team_id, a.team().unwrap().team_id);
        prepare_data_dir(&settings.data_dir, &settings.team).unwrap();

        // A's data reaches the cloud device through the relay; the cloud device shows up on A as a cloud device.
        m.services[0].client().await.unwrap().batch_execute("insert into public.engine_notes values (1, 'from A')").await.unwrap();
        let engine = start(m.services[1].clone(), &settings).await.unwrap();
        assert!(engine.runner.is_paused(), "no lease yet, so no jobs");
        let db = engine.db.clone();
        until("A's note on the cloud device", move || {
            let db = db.clone();
            Box::pin(async move { !query(&db, "select 1 from public.engine_notes where id = 1").await.is_empty() })
        })
        .await;
        let (adb, id) = (m.services[0].clone(), cloud_id.clone());
        until("the cloud device's row on A", move || {
            let (adb, id) = (adb.clone(), id.clone());
            Box::pin(async move { !query(&adb, &format!("select 1 from climbos_team.devices where device_id = '{id}' and kind = 'cloud' and not is_sender")).await.is_empty() })
        })
        .await;
        let (s, _) = a.local_api("POST", "/__climbos/devices/sender", &json!({ "deviceId": cloud_id }), &ann).await.unwrap();
        assert_eq!(s, 409, "the cloud device is never the chosen sending Mac");

        // The sending Mac holds the lease; the cloud device stands by.
        assert!(a.lease_tick().await);
        let rt = engine.runtime.clone();
        until("a relay round on the cloud device", move || {
            let rt = rt.clone();
            Box::pin(async move { !rt.status()["cloud"]["lastOk"].is_null() })
        })
        .await;
        assert!(!engine.runtime.lease_tick().await, "a Mac holds the lease");
        assert!(engine.runner.is_paused());

        // The Mac goes to sleep: its lease runs out (here, at once) and the cloud device takes over.
        relay.store.lock().unwrap().meta.insert("lease_until".into(), "0".into());
        let rt = engine.runtime.clone();
        until("the cloud device to hold the lease", move || {
            let rt = rt.clone();
            Box::pin(async move { rt.lease_tick().await })
        })
        .await;
        assert_eq!(relay.store.lock().unwrap().meta.get("lease_holder").map(String::as_str), Some(cloud_id.as_str()));
        assert!(!engine.runner.is_paused(), "jobs run while the lease is held here");
        assert_eq!(engine.status()["holdsLease"], true);

        // A's sync center and Admin › Devices show the cloud device sending.
        let a2 = a.clone();
        let id = cloud_id.clone();
        until("A to see the cloud device sending", move || {
            let (a, id, ann) = (a2.clone(), id.clone(), a2.person_caller());
            Box::pin(async move {
                let (_, st) = a.local_api("GET", "/__climbos/sync/status", &Value::Null, &ann).await.unwrap();
                let (_, devices) = a.local_api("GET", "/__climbos/devices", &Value::Null, &ann).await.unwrap();
                let in_center = st["macs"].as_array().into_iter().flatten().any(|m| m["deviceId"] == json!(id) && m["kind"] == "cloud" && m["sending"] == true);
                let in_devices = devices["devices"].as_array().into_iter().flatten().any(|d| d["device_id"] == json!(id) && d["kind"] == "cloud" && d["sending"] == true);
                in_center && in_devices
            })
        })
        .await;

        // The Mac wakes: it asks again, the relay refuses the standby's renewal, and the Mac has it back.
        let _ = a.lease_tick().await;
        assert!(!engine.runtime.lease_tick().await, "the cloud device gives the lease back");
        assert!(engine.runner.is_paused());
        assert!(a.lease_tick().await);
        assert_eq!(relay.store.lock().unwrap().meta.get("lease_holder").map(String::as_str), Some(a.team().unwrap().device_id.as_str()));

        engine.stop(Duration::from_secs(1)).await;
        a.stop();
    });
}
