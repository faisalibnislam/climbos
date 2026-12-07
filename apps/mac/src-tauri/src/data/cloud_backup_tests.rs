//! Cloud copies (cloud_backup.rs): the file format (round trip, every kind of damage refused, an earlier team key
//! still opens an old copy, another team's key doesn't), 7 daily + 4 weekly, the power rule, and on a temporary
//! PostgreSQL 19 cluster with the fake relay: the nightly backup's dump encrypted and uploaded in parts, one Mac a
//! day, old copies deleted, a background upload waiting on battery, and the Owner's "Restore from cloud copy"
//! (download, decrypt, then the rollback's preview from it), refused for an Admin.

use std::sync::Arc;
use std::time::Duration;

use serde_json::json;

use super::cloud_backup::*;
use super::pg::s;
use super::rpc::Caller;
use super::tests::{clone_env, setup, status};
use crate::sync::cloud::fake::FakeRelay;
use crate::sync::crypto::{self, Team};

fn team(url: &str) -> Team {
    crypto::new_team("aaaa000000000001", &crypto::to_base64(&crypto::random_bytes(32)), &crypto::to_base64(&crypto::random_bytes(32)), Some(url))
}

fn no_stop() -> Result<(), String> {
    Ok(())
}

fn bytes(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i * 31 % 251) as u8).collect()
}

#[test]
fn a_copy_opens_only_whole_and_with_the_team_key_that_made_it() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let t = team("http://x");
    // Three chunks (the last one short).
    let plain = bytes(2 * CHUNK + 12345);
    std::fs::write(d.join("dump"), &plain).unwrap();
    let seen = std::sync::Mutex::new(vec![]);
    let h = encrypt_file(&t, &d.join("dump"), &d.join("c.cbak"), "2026-12-07T02:00:00Z", "b1", &|done, total| seen.lock().unwrap().push((done, total)), &no_stop).unwrap();
    assert_eq!(h.plain_bytes, plain.len() as u64);
    assert_eq!(seen.lock().unwrap().len(), 3);
    let enc = std::fs::read(d.join("c.cbak")).unwrap();
    assert!(!enc.windows(64).any(|w| w == &plain[1000..1064]), "the copy holds no plaintext");
    decrypt_file(&t, &d.join("c.cbak"), &d.join("out"), &|_, _| {}, &no_stop).unwrap();
    assert_eq!(std::fs::read(d.join("out")).unwrap(), plain);

    // Damage anywhere is refused, and nothing half-written is left as the dump.
    let try_with = |b: &[u8]| {
        std::fs::write(d.join("bad.cbak"), b).unwrap();
        let _ = std::fs::remove_file(d.join("bad-out"));
        let r = decrypt_file(&t, &d.join("bad.cbak"), &d.join("bad-out"), &|_, _| {}, &no_stop);
        assert!(!d.join("bad-out").exists());
        r
    };
    let mut flipped = enc.clone();
    let mid = flipped.len() / 2;
    flipped[mid] ^= 1;
    assert!(try_with(&flipped).unwrap_err().contains("damaged"));
    assert!(try_with(&enc[..enc.len() - 100]).is_err(), "cut short");
    let mut longer = enc.clone();
    longer.extend_from_slice(b"extra");
    assert!(try_with(&longer).is_err(), "something added");
    assert!(try_with(b"not a copy at all").unwrap_err().contains("isn't a climbOS cloud copy"));
    // The header is bound to the chunks: a changed date makes every chunk fail.
    let text = String::from_utf8_lossy(&enc[..300]).to_string();
    let swapped = text.replacen("2026-12-07", "2026-12-08", 1);
    let mut moved = swapped.into_bytes();
    moved.extend_from_slice(&enc[300..]);
    assert!(try_with(&moved).is_err());

    // After a change of key the earlier key, kept in previous_keys, still opens it; another team's doesn't.
    let mut rotated = t.clone();
    rotated.previous_keys = vec![t.team_key.clone()];
    rotated.team_key = crypto::to_base64(&crypto::random_bytes(32));
    rotated.key_epoch = 1;
    decrypt_file(&rotated, &d.join("c.cbak"), &d.join("out2"), &|_, _| {}, &no_stop).unwrap();
    let other = team("http://x");
    assert!(decrypt_file(&other, &d.join("c.cbak"), &d.join("out3"), &|_, _| {}, &no_stop).unwrap_err().contains("team key this Mac doesn't have"));
    // An empty dump still makes a copy that opens.
    std::fs::write(d.join("empty"), b"").unwrap();
    encrypt_file(&t, &d.join("empty"), &d.join("e.cbak"), "x", "b2", &|_, _| {}, &no_stop).unwrap();
    decrypt_file(&t, &d.join("e.cbak"), &d.join("e-out"), &|_, _| {}, &no_stop).unwrap();
    assert_eq!(std::fs::read(d.join("e-out")).unwrap(), b"");
}

#[test]
fn seven_days_then_four_weeks_are_kept() {
    let start = chrono::NaiveDate::from_ymd_opt(2026, 12, 7).unwrap();
    // 60 days of copies, plus a name that isn't a day.
    let mut names: Vec<String> = (0..60).map(|i| format!("{}.cbak", start - chrono::Duration::days(i))).collect();
    names.push("notes.txt".into());
    let (keep, delete) = plan_retention(&names);
    assert_eq!(keep.len(), 11);
    assert_eq!(keep[..7], names[..7]);
    // 2026-12-07 is a Monday: the dailies reach back to Tuesday 12-01, in ISO weeks 49 and 50; then the newest copy of
    // weeks 48, 47, 46 and 45 (their Sundays).
    assert_eq!(keep[7..], ["2026-11-29.cbak", "2026-11-22.cbak", "2026-11-15.cbak", "2026-11-08.cbak"]);
    assert_eq!(delete.len(), 49);
    assert!(!delete.contains(&"notes.txt".to_string()));
    // Few copies: nothing goes.
    let (k, d) = plan_retention(&names[..5]);
    assert_eq!((k.len(), d.len()), (5, 0));
    // Gaps: a copy a week apart is kept as the weekly one.
    let sparse: Vec<String> = ["2026-12-07", "2026-12-06", "2026-11-20", "2026-11-19", "2026-10-01", "2026-09-01", "2026-08-01", "2026-07-01", "2026-06-01", "2026-05-01", "2026-04-01", "2026-03-01"].iter().map(|d| format!("{d}.cbak")).collect();
    let (k, d) = plan_retention(&sparse);
    assert_eq!(k.len(), 11);
    assert_eq!(d, ["2026-03-01.cbak"]);
}

#[test]
fn background_uploads_wait_on_battery_and_when_background_work_stops() {
    use crate::bgwork::{Decision, Inputs, Speed};
    use crate::compute::{PowerSource, Thermal};
    let go = Decision { speed: Speed::Moderate, code: "ok", why: "Running".into() };
    let inputs = |power, pct: Option<u8>, low| Inputs { idle_ms: Some(0), calm_secs: 0, idle_after_secs: 180, power, battery_percent: pct, low_power: low, thermal: Thermal::Nominal, device_paused: false };
    assert_eq!(upload_wait(&go, &inputs(PowerSource::Ac, Some(5), false)), None);
    assert_eq!(upload_wait(&go, &inputs(PowerSource::Battery, Some(80), false)), None);
    assert!(upload_wait(&go, &inputs(PowerSource::Battery, Some(49), false)).unwrap().contains("49%"));
    assert!(upload_wait(&go, &inputs(PowerSource::Battery, None, false)).is_some());
    assert!(upload_wait(&go, &inputs(PowerSource::Battery, Some(90), true)).unwrap().contains("Low Power"));
    let stopped = Decision { speed: Speed::Stopped, code: "paused", why: "Paused in Admin › Devices".into() };
    assert_eq!(upload_wait(&stopped, &inputs(PowerSource::Ac, Some(100), false)).as_deref(), Some("Paused in Admin › Devices."));
}

fn caller(sub: &str) -> Caller {
    Caller { role: "authenticated".into(), claims: json!({ "sub": sub }) }
}

#[test]
fn the_newest_backup_goes_up_encrypted_once_a_day_and_the_owner_can_restore_it() {
    let Some(t) = setup() else { return };
    let relay = FakeRelay::start();
    let ann = team(&relay.url);
    relay.store.lock().unwrap().token_hash = Some(crypto::hex(&crypto::sha256(crypto::relay_token(&ann.team_id, &ann.team_key).unwrap().as_bytes())));
    let today = local_day(super::util::now_ms());
    let today_d = chrono::NaiveDate::parse_from_str(&today, "%Y-%m-%d").unwrap();
    // 20 older copies already up (any bytes: they're only listed and deleted).
    for i in 1..=20 {
        relay.store.lock().unwrap().copies.insert(format!("{}.cbak", today_d - chrono::Duration::days(i)), (vec![1, 2, 3], json!({})));
    }
    let env_with = |tm: Team, wait: Option<&'static str>| {
        let mut e = clone_env(&t.env);
        let u = relay.url.clone();
        e.cloud = Some(CloudDeps { team: Arc::new(move || Some(tm.clone())), relay_url: Arc::new(move || u.clone()), power_wait: Arc::new(move || wait.map(str::to_string)) });
        Arc::new(e)
    };
    let a = env_with(ann.clone(), None);
    tauri::async_runtime::block_on(async {
        let run = |env: Arc<super::DataEnv>, payload: serde_json::Value| async move {
            let id = super::jobs::queue_data_job(&env.pg, super::jobs::QueueOpts { kind: KIND, user_id: None, dataset_id: None, payload, detail: "Test".into(), audit: None }).await.unwrap().0;
            let task = upload_task(env.clone());
            let _ = task(json!({ "directory_job_id": id }), super::jobs::TaskHelpers::default()).await;
            env.pg.one("select status, error, result from public.directory_jobs where id = $1::uuid", vec![json!(id)]).await.unwrap().unwrap()
        };

        // No backup yet: nothing to upload, said plainly.
        let j = run(a.clone(), json!({})).await;
        assert_eq!(s(&j, "status"), "failed");
        assert!(s(&j, "error").contains("no backup with a copy of the database"), "{j:?}");
        assert!(read_state(&a.data_dir)["last_error"].is_string());

        // A background upload on battery waits, and asks the relay nothing.
        t.run_rpc("climbos_data_backup_now", json!({})).await;
        let calls = relay.store.lock().unwrap().calls.len();
        let j = run(env_with(ann.clone(), Some("Waiting: the Mac is on battery at 20%.")), json!({})).await;
        assert_eq!(s(&j, "status"), "done");
        assert!(j["result"]["result"]["waiting"].as_str().unwrap().contains("20%"));
        assert_eq!(relay.store.lock().unwrap().calls.len(), calls);
        // "Upload now" skips the power rule: the newest backup's dump goes up encrypted.
        let j = run(env_with(ann.clone(), Some("Waiting: on battery.")), json!({ "manual": true })).await;
        assert_eq!(s(&j, "status"), "done", "{j:?}");
        let name = format!("{today}.cbak");
        let (enc, meta) = relay.store.lock().unwrap().copies.get(&name).cloned().unwrap();
        assert_eq!(meta["device"], "aaaa000000000001");
        assert_eq!(meta["keyId"], key_id(&ann.team_id, &ann.team_key).unwrap());
        // 7 daily + the weeks before them kept (20 days back reach 2 or 3 earlier ISO weeks), the rest deleted.
        let names: Vec<String> = relay.store.lock().unwrap().copies.keys().cloned().collect();
        let all: Vec<String> = (0..=20).map(|i| format!("{}.cbak", today_d - chrono::Duration::days(i))).collect();
        let (mut want, gone) = plan_retention(&all);
        want.sort();
        assert_eq!(names, want);
        assert!(!gone.is_empty() && names.len() >= 9 && names.len() <= 11, "{names:?}");
        // The copy is today's backup, byte for byte, once decrypted.
        let b = &super::backups::list_backups(&t.data, &t.env.dir.root())[0];
        let dump = super::backups::backup_root(b).join(b["id"].as_str().unwrap()).join("db").join(super::pgdump::DUMP_FILE);
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("c.cbak"), &enc).unwrap();
        decrypt_file(&ann, &dir.path().join("c.cbak"), &dir.path().join("out"), &|_, _| {}, &no_stop).unwrap();
        assert_eq!(std::fs::read(dir.path().join("out")).unwrap(), std::fs::read(&dump).unwrap());
        assert!(!a.data_dir.join("backups/.cloud-upload").exists(), "the encrypted file is cleaned up");
        let st = read_state(&a.data_dir);
        assert_eq!(st["last_ok_day"], today.as_str());
        assert!(st.get("last_error").is_none());
        assert!(!upload_due(&a, super::util::now_ms()), "not again today");

        // Bob's Mac, same team: today's copy is done, so it doesn't upload a second one.
        let mut bob = ann.clone();
        bob.device_id = "bbbb000000000002".into();
        let parts_before = relay.store.lock().unwrap().calls.iter().filter(|c| c.contains("/backups/part")).count();
        let j = run(env_with(bob, None), json!({ "manual": true })).await;
        assert_eq!(s(&j, "status"), "done");
        assert!(j["result"]["result"]["skipped"].as_str().unwrap().contains("already up"));
        assert_eq!(relay.store.lock().unwrap().calls.iter().filter(|c| c.contains("/backups/part")).count(), parts_before);

        // A removed teammate's old key gets nothing from the relay.
        let gone = team(&relay.url);
        let j = run(env_with(gone, None), json!({ "manual": true })).await;
        assert_eq!(s(&j, "status"), "failed");

        // Restore from cloud copy: the Owner only.
        let c = call(&a, "climbos_data_cloud_list", json!({}), &caller(&t.admin)).await.unwrap();
        assert_eq!(c["copies"].as_array().unwrap().len(), names.len());
        let e = call(&a, "climbos_data_cloud_fetch", json!({ "name": name }), &caller(&t.admin)).await.unwrap_err();
        assert_eq!(status(&e), 403);
        assert_eq!(status(&call(&a, "climbos_data_cloud_status", json!({}), &caller(&t.member)).await.unwrap_err()), 403);
        let r = call(&a, "climbos_data_cloud_fetch", json!({ "name": name }), &caller(&t.owner)).await.unwrap();
        assert_eq!(r["started"], true);
        let mut f = json!({});
        for _ in 0..200 {
            f = call(&a, "climbos_data_cloud_status", json!({}), &caller(&t.owner)).await.unwrap()["fetch"].clone();
            if f["state"] != "running" {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(f["state"], "ready", "{f:?}");
        assert_eq!(f["cloud_id"], today.as_str());
        let (file, _) = fetched(&a.data_dir, &today).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), std::fs::read(&dump).unwrap());
        // The rollback puts the database back from it (its preview here; rollback_tests.rs covers the rest).
        let c = crate::postgres::owner_client(&t.socket, crate::postgres::DATABASE).await.unwrap();
        crate::sync::store::install(&c, "mac-a").await.unwrap();
        let p = super::rollback::call(&a, "climbos_data_rollback_preview", json!({ "cloud_id": today }), &caller(&t.owner)).await.unwrap();
        assert_eq!(p["backup"]["kind"], "cloud");
        assert!(super::rollback::call(&a, "climbos_data_rollback_preview", json!({ "cloud_id": "2020-01-01" }), &caller(&t.owner)).await.is_err());
    });
}
