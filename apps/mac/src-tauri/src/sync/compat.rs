//! Compatibility with 1.2.x (the TypeScript in the background window): the fixtures in compat/ are written by
//! apps/mac/src/engine/sync/rust-compat.test.ts (ts-fixture.json) and by these tests (rust-fixture.json, with
//! CLIMBOS_WRITE_COMPAT=1), and each side checks the other's: keys, sealed values, LAN pulls and answers, relay blobs
//! and captured changes, applied to the same rows. The live test (sync-live.test.ts with runtime/live.rs) goes further:
//! real LAN and relay traffic between a TypeScript Mac and a Rust one.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::crypto::{self, Team};
use super::store::{self, Change};
use super::testing::Macs;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Derived {
    tag: String,
    relay_token: String,
    sync_key_hex: String,
    pairing: Pairing,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pairing {
    code: String,
    nonce: String,
    key_hex: String,
}

#[derive(Deserialize, Serialize)]
struct SealedValue {
    value: Value,
    blob: String,
}

#[derive(Deserialize, Serialize)]
struct LanPair {
    request: String,
    response: String,
}

#[derive(Deserialize)]
struct TsFixture {
    team: Team,
    derived: Derived,
    sealed: SealedValue,
    lan: LanPair,
    relay: Vec<super::cloud::Sealed>,
    ddl: String,
    writes: String,
    changes: Vec<Change>,
    state: Map<String, Value>,
}

#[derive(Serialize)]
struct RustFixture {
    sealed: SealedValue,
    lan: LanPair,
    relay: Vec<super::cloud::Sealed>,
    changes: Vec<Change>,
}

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/sync/compat")
}

fn ts() -> TsFixture {
    serde_json::from_str(include_str!("compat/ts-fixture.json")).expect("ts-fixture.json")
}

/// Numbers by value: Postgres writes numeric 0.00 as `0.00`, which JavaScript reads as 0 and serde_json as 0.0.
fn norm(v: &Value) -> Value {
    match v {
        Value::Number(n) => n.as_f64().map(|f| json!(f)).unwrap_or_else(|| v.clone()),
        Value::Array(a) => Value::Array(a.iter().map(norm).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), norm(v))).collect()),
        other => other.clone(),
    }
}

/// A change without where and when it was made: what must match between the two ports.
fn strip(cs: &[Change]) -> Vec<Value> {
    cs.iter().map(|c| norm(&json!({ "tbl": c.tbl, "pk": c.pk, "op": c.op, "row": c.row }))).collect()
}

async fn state(c: &tokio_postgres::Client) -> Map<String, Value> {
    let mut out = Map::new();
    for t in ["compat_items", "compat_links"] {
        let r = store::query_one(c, &format!("select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text), '[]')::text as s from public.{t} t"), &[]).await.unwrap().unwrap();
        out.insert(t.into(), r["s"].clone());
    }
    out
}

#[test]
fn the_typescripts_keys_and_sealed_values_open_here() {
    let f = ts();
    assert_eq!(crypto::team_tag(&f.team.team_id), f.derived.tag);
    assert_eq!(crypto::relay_token(&f.team.team_id, &f.team.team_key).unwrap(), f.derived.relay_token);
    assert_eq!(crypto::hex(&crypto::hkdf32(&crypto::from_base64(&f.team.team_key).unwrap(), &f.team.team_id, "climbos-sync-v1")), f.derived.sync_key_hex);
    let pk = crypto::hkdf32(crypto::normalise_code(&f.derived.pairing.code).as_bytes(), &f.derived.pairing.nonce, "climbos-pair-v1");
    assert_eq!(crypto::hex(&pk), f.derived.pairing.key_hex);
    let key = crypto::sync_key(&f.team.team_id, &f.team.team_key).unwrap();
    assert_eq!(crypto::open::<Value>(&key, &f.sealed.blob).unwrap(), f.sealed.value);
    // A 1.2.x Mac's LAN pull, as this Mac's server reads it, and its answer, as this Mac's client reads it.
    let ask: Value = crypto::open(&key, &f.lan.request).unwrap();
    assert_eq!(ask["from"], "aaaa000000000001");
    assert!(ask["vector"].is_object());
    let answer: Value = crypto::open(&key, &f.lan.response).unwrap();
    let changes: Vec<Change> = serde_json::from_value(answer["changes"].clone()).unwrap();
    assert_eq!(answer["more"], false);
    assert_eq!(strip(&changes), strip(&f.changes));
    // Relay blobs a 1.2.x Mac pushed.
    assert_eq!(f.relay.len(), f.changes.len());
    for (s, c) in f.relay.iter().zip(&f.changes) {
        let body: Value = crypto::open(&key, &s.blob).unwrap();
        assert_eq!((s.origin.as_str(), s.hlc.as_str()), (c.origin.as_str(), c.hlc.as_str()));
        assert_eq!(norm(&body), norm(&json!({ "tbl": c.tbl, "pk": c.pk, "op": c.op, "row": c.row })));
    }
}

#[test]
fn the_typescripts_changes_apply_here_and_this_ports_changes_match_them() {
    let f = ts();
    let Some(m) = Macs::start_with(2, &f.ddl) else { return };
    tauri::async_runtime::block_on(async {
        // Applied here (a 1.5 Mac), the TypeScript's changes give the same rows as on the Mac that made them.
        let a = m.services[0].client().await.unwrap();
        store::install(&a, "cccc000000000003").await.unwrap();
        store::reset_log(&a).await.unwrap();
        assert_eq!(store::apply_changes(&a, &f.changes).await.unwrap(), f.changes.len());
        assert_eq!(state(&a).await, f.state);
        assert_eq!(store::int(&store::query_one(&a, "select count(*)::int as n from climbos_sync.failed", &[]).await.unwrap().unwrap(), "n"), 0);

        // The same writes on a 1.5 Mac capture the same changes.
        let b = m.services[1].client().await.unwrap();
        store::install(&b, "bbbb000000000002").await.unwrap();
        store::reset_log(&b).await.unwrap();
        b.batch_execute(&f.writes).await.unwrap();
        let (mine, more) = store::changes_since(&b, &Map::new(), 2000).await.unwrap();
        assert!(!more);
        assert_eq!(strip(&mine), strip(&f.changes));
        assert_eq!(state(&b).await, f.state);

        if std::env::var("CLIMBOS_WRITE_COMPAT").as_deref() == Ok("1") {
            let key = crypto::sync_key(&f.team.team_id, &f.team.team_key).unwrap();
            let value = json!({ "text": "Ünïcødé ✓ from Rust", "n": 2.25, "list": [true, null, "y"], "big": 9007199254740991u64 });
            let mut vector = Map::new();
            vector.insert("aaaa000000000001".into(), json!(f.changes.last().unwrap().hlc));
            let fixture = RustFixture {
                sealed: SealedValue { blob: crypto::seal(&key, &value).unwrap(), value },
                lan: LanPair {
                    request: crypto::seal(&key, &json!({ "from": "bbbb000000000002", "vector": vector })).unwrap(),
                    response: crypto::seal(&key, &json!({ "changes": mine, "more": false })).unwrap(),
                },
                relay: mine
                    .iter()
                    .map(|c| super::cloud::Sealed { origin: c.origin.clone(), hlc: c.hlc.clone(), blob: crypto::seal(&key, &json!({ "tbl": c.tbl, "pk": c.pk, "op": c.op, "row": c.row })).unwrap() })
                    .collect(),
                changes: mine.clone(),
            };
            std::fs::write(dir().join("rust-fixture.json"), format!("{}\n", serde_json::to_string_pretty(&fixture).unwrap())).unwrap();
        }
    });
}

#[test]
fn the_rust_fixture_is_current() {
    // What the TypeScript test opens must still open here (written by the test above).
    let f = ts();
    let text = std::fs::read_to_string(dir().join("rust-fixture.json")).expect("rust-fixture.json (CLIMBOS_WRITE_COMPAT=1 cargo test sync::compat)");
    let r: Value = serde_json::from_str(&text).unwrap();
    let key = crypto::sync_key(&f.team.team_id, &f.team.team_key).unwrap();
    assert_eq!(crypto::open::<Value>(&key, r["sealed"]["blob"].as_str().unwrap()).unwrap(), r["sealed"]["value"]);
    let changes: Vec<Change> = serde_json::from_value(r["changes"].clone()).unwrap();
    assert_eq!(strip(&changes), strip(&f.changes));
}

/// Live against a 1.2.x Mac: this test starts a Rust Mac (LAN server on 127.0.0.1) and a fake relay, then runs the
/// TypeScript Mac (apps/mac/src/engine/sync/sync-live.test.ts under vitest) and syncs with it both ways over both
/// transports. Needs pnpm and the repository's node_modules: `cargo test --lib sync::compat::live -- --ignored`.
#[test]
#[ignore]
fn live_with_a_typescript_mac() {
    use super::cloud::{fake::FakeRelay, CloudRelay};
    use super::lan::{Lan, LanOptions, Peer};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let f = ts();
    let Some(m) = Macs::start_with(1, &f.ddl) else { return };
    let relay = FakeRelay::start();
    let dir = std::env::temp_dir().join(format!("climbos-live-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let rust_team = Team { device_id: "bbbb000000000002".into(), relay_url: None, ..f.team.clone() };
    let ts_team = Team { device_id: "aaaa000000000001".into(), ..rust_team.clone() };
    let count = |c: &tokio_postgres::Client, b: &str| {
        let sql = format!("select count(*)::int as n from public.compat_links where b = '{b}'");
        tauri::async_runtime::block_on(async { store::int(&store::query_one(c, &sql, &[]).await.unwrap().unwrap(), "n") })
    };

    let svc = m.services[0].clone();
    let c = tauri::async_runtime::block_on(svc.client()).unwrap();
    tauri::async_runtime::block_on(async {
        store::install(&c, &rust_team.device_id).await.unwrap();
        store::reset_log(&c).await.unwrap();
        // R1: for the TypeScript Mac to pull over the network.
        c.batch_execute("insert into public.compat_links values (1, 'rust-lan', '{\"from\": \"rust\"}')").await.unwrap();
    });
    let lan = Lan::new(svc.clone(), Some(rust_team.clone()), "Rust Mac", LanOptions { mdns: None, paused: Arc::new(|| false), log: Arc::new(|m| eprintln!("[lan] {m}")), bind: "127.0.0.1".into() });
    lan.start().unwrap();
    let (t, url) = (rust_team.clone(), relay.url.clone());
    let cloud = CloudRelay::new(svc.clone(), Arc::new(move || Some(t.clone())), Arc::new(move || url.clone()));
    tauri::async_runtime::block_on(cloud.install()).unwrap();

    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let mut child = std::process::Command::new("pnpm")
        .args(["vitest", "run", "apps/mac/src/engine/sync/sync-live.test.ts"])
        .current_dir(&root)
        .env("CLIMBOS_LIVE_DIR", &dir)
        .env("CLIMBOS_LIVE_TEAM", serde_json::to_string(&ts_team).unwrap())
        .env("CLIMBOS_LIVE_RUST", format!("127.0.0.1:{}", lan.port()))
        .env("CLIMBOS_LIVE_RUST_DEVICE", &rust_team.device_id)
        .env("CLIMBOS_LIVE_RELAY", &relay.url)
        .spawn()
        .expect("pnpm");
    let t0 = Instant::now();
    while !dir.join("ts-port").exists() {
        if let Some(status) = child.try_wait().unwrap() {
            panic!("the TypeScript Mac stopped early: {status}");
        }
        assert!(t0.elapsed() < Duration::from_secs(180), "the TypeScript Mac didn't start");
        std::thread::sleep(Duration::from_millis(100));
    }
    // The TypeScript Mac pulled R1 over the network (its test checks), and pushed T1 to the relay.
    let ts_port: u16 = std::fs::read_to_string(dir.join("ts-port")).unwrap().trim().parse().unwrap();
    tauri::async_runtime::block_on(async {
        // T1 through the relay.
        let (_, applied) = cloud.round().await.unwrap();
        assert!(applied > 0);
    });
    assert_eq!(count(&c, "ts-relay"), 1, "T1 through the relay");
    assert_eq!(count(&c, "ts-lan"), 0, "T2 is only on the network");
    // T2 over the network.
    lan.add_peer(Peer { device_id: ts_team.device_id.clone(), host: "127.0.0.1".into(), port: ts_port, team: crypto::team_tag(&ts_team.team_id) });
    let (peers, applied) = tauri::async_runtime::block_on(lan.pull_all(&|_, _, _| {})).unwrap();
    assert_eq!(peers, 1);
    assert!(applied > 0);
    assert_eq!(count(&c, "ts-lan"), 1, "T2 over the network");
    // The TypeScript Mac has R1: it confirmed it when it pulled (acks), so nothing of this Mac's waits to send there.
    // R2 through the relay.
    tauri::async_runtime::block_on(async {
        c.batch_execute("insert into public.compat_links values (2, 'rust-relay', '{\"from\": \"rust\", \"list\": [1, 2.5, null], \"text\": \"Ünïcødé ✓\"}')").await.unwrap();
        cloud.round().await.unwrap();
    });
    std::fs::write(dir.join("rust-done"), "ok").unwrap();
    let status = child.wait().unwrap();
    assert!(status.success(), "the TypeScript Mac's checks failed");
    assert!(dir.join("ts-done").exists());
    lan.stop();
    let _ = std::fs::remove_dir_all(&dir);
}
