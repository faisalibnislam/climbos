//! The cloud path for team sync (always on, owner rule): the Rust side of apps/mac/src/engine/sync/cloud.ts. Every
//! round this Mac pushes changes the relay doesn't have yet and pulls ones it doesn't have, alongside the local
//! network. Bodies are sealed with the team key; the relay (apps/relay, a Cloudflare Durable Object per team) only
//! stores and forwards. The protocol is apps/relay/src/index.ts's:
//! - `POST /v1/teams/<tag>/push` `{changes: [{origin, hlc, blob}]}` → `{stored, vector}`;
//! - `POST /v1/teams/<tag>/pull` `{vector, limit}` → `{changes: [{origin, hlc, blob}], more}`;
//! - `POST /v1/teams/<tag>/lease` `{device, preferred, ttlMs}` → `{granted, holder, until}`;
//! - `GET /health`;
//! - `POST /v1/pair/<sha256 of the code>/offer|take` for pairing across networks;
//!
//! with `authorization: Bearer <relay token>` on the team calls. A blob is the sealed JSON of `{tbl, pk, op, row}`.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::controller::now_ms;
use super::crypto::{self, Team};
use super::store::{self, p, Change};
use crate::db::Service;

pub const DEFAULT_RELAY: &str = "https://sync.climbos.app";
/// Row data per push, so one round never holds more than a few megabytes of changes and their sealed copies.
pub const PUSH_BATCH_BYTES: i64 = 1_000_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sealed {
    pub origin: String,
    pub hlc: String,
    pub blob: String,
}

/// A change's body as the relay keeps it (sealed): the same key order as the TypeScript's.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Body {
    tbl: String,
    pk: Value,
    op: String,
    row: Option<Value>,
    /// 1.5.10 and later (store::Change): left out when empty, so the body is byte for byte what earlier versions seal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cols: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    prev: Option<String>,
}

/// A round moving changes right now (the sync center's transfers).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelayTransfer {
    pub direction: String,
    pub done: u64,
    pub total: Option<u64>,
    pub started_at: u64,
    pub by_type: BTreeMap<String, u64>,
}

/// What the sync center reads from the relay client.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RelayFacts {
    pub last_ok: Option<u64>,
    pub last_error: Option<String>,
    pub last_error_at: Option<u64>,
    /// The relay's HTTP status on the last failed call (401 and 403 mean it refused this Mac).
    pub last_status: Option<u16>,
    pub last_latency_ms: Option<u64>,
    pub transfer: Option<RelayTransfer>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Lease {
    pub granted: bool,
    pub holder: String,
    pub until: u64,
}

/// An HTTP failure as the TypeScript's fetch put it (the sync center reads these words: center_core::plain_sync_error).
fn fetch_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "The operation timed out.".into()
    } else if e.is_connect() {
        "fetch failed: couldn't connect (ECONNREFUSED or no network)".into()
    } else {
        "fetch failed: the network connection was lost".into()
    }
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder().build().expect("an HTTP client")
}

pub type TeamFn = Arc<dyn Fn() -> Option<Team> + Send + Sync>;
pub type UrlFn = Arc<dyn Fn() -> String + Send + Sync>;

pub struct CloudRelay {
    db: Arc<Service>,
    team: TeamFn,
    relay_url: UrlFn,
    http: reqwest::Client,
    facts: Mutex<RelayFacts>,
    /// A relay without `prune` (deployed before 1.5.10) answers 404: asked again after this (ms).
    prune_off_until: std::sync::atomic::AtomicU64,
    /// The relay answered this Mac's token with a change-of-key record (410, sync/rotation.rs): for the runtime.
    rotation: Mutex<Option<String>>,
}

impl CloudRelay {
    pub fn new(db: Arc<Service>, team: TeamFn, relay_url: UrlFn) -> Arc<CloudRelay> {
        Arc::new(CloudRelay { db, team, relay_url, http: http_client(), facts: Mutex::new(RelayFacts::default()), prune_off_until: Default::default(), rotation: Mutex::new(None) })
    }

    pub async fn install(&self) -> Result<(), String> {
        let c = self.db.client().await.map_err(|e| e.message)?;
        c.batch_execute("alter table climbos_sync.state add column if not exists cloud_seq bigint not null default 0").await.map_err(|e| e.to_string())
    }

    pub fn facts(&self) -> RelayFacts {
        self.facts.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn with<T>(&self, f: impl FnOnce(&mut RelayFacts) -> T) -> T {
        f(&mut self.facts.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn base(&self) -> String {
        (self.relay_url)().trim_end_matches('/').to_string()
    }

    async fn call(&self, team: &Team, action: &str, body: &Value) -> Result<Value, String> {
        let t0 = Instant::now();
        self.with(|f| f.last_status = None);
        let token = crypto::relay_token(&team.team_id, &team.team_key)?;
        let res = self
            .http
            .post(format!("{}/v1/teams/{}/{action}", self.base(), crypto::team_tag(&team.team_id)))
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .body(body.to_string())
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .map_err(fetch_error)?;
        self.with(|f| f.last_latency_ms = Some(t0.elapsed().as_millis() as u64));
        let status = res.status().as_u16();
        if !res.status().is_success() {
            self.with(|f| f.last_status = Some(status));
            // The team's key changed (someone was removed): the relay hands back the signed record and nothing else.
            if status == 410 {
                let text = res.text().await.unwrap_or_default();
                if let Some(r) = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("rotated").and_then(Value::as_str).map(str::to_string)) {
                    *self.rotation.lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
                }
                return Err("The team's key changed".into());
            }
            return Err(format!("climbOS cloud answered {status}"));
        }
        let text = res.text().await.map_err(fetch_error)?;
        serde_json::from_str(&text).map_err(|e| format!("climbOS cloud sent something unexpected: {e}"))
    }

    /// A change-of-key record the relay answered with since the last time this was asked.
    pub fn take_rotation(&self) -> Option<String> {
        self.rotation.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// One cheap team call (status), only to learn whether the team's key changed: used while nobody is signed in on
    /// this Mac, so a removed Mac still hears about its removal.
    pub async fn probe(&self) -> Option<String> {
        let team = (self.team)()?;
        let _ = self.call(&team, "status", &json!({})).await;
        self.take_rotation()
    }

    /// Swaps the team's relay token for the new key's (sync/rotation.rs), leaving the signed record for Macs that still
    /// use the old one. Called with the old key's team. Err keeps the relay's status in facts (410: someone else
    /// changed the key first; their record is in take_rotation).
    pub async fn rotate(&self, team: &Team, new_token_hash: &str, record: &str, epoch: u32) -> Result<(), String> {
        self.call(team, "rotate", &json!({ "tokenHash": new_token_hash, "record": record, "epoch": epoch })).await.map(|_| ())
    }

    /// Asks the relay for the sending lease (see apps/relay). Returns whether this device holds it now.
    pub async fn lease(&self, preferred: bool, ttl_ms: u64) -> Result<Lease, String> {
        let Some(team) = (self.team)() else { return Ok(Lease { granted: false, holder: String::new(), until: 0 }) };
        let v = self.call(&team, "lease", &json!({ "device": team.device_id, "preferred": preferred, "ttlMs": ttl_ms })).await?;
        serde_json::from_value(v).map_err(|e| format!("climbOS cloud sent something unexpected: {e}"))
    }

    /// Whether the relay answers at all (GET /health, no team call): checked before a push after a failed round.
    async fn reachable(&self) -> Result<(), String> {
        let t0 = Instant::now();
        let res = self.http.get(format!("{}/health", self.base())).timeout(Duration::from_secs(10)).send().await.map_err(fetch_error)?;
        self.with(|f| f.last_latency_ms = Some(t0.elapsed().as_millis() as u64));
        if !res.status().is_success() {
            let status = res.status().as_u16();
            self.with(|f| f.last_status = Some(status));
            return Err(format!("climbOS cloud answered {status}"));
        }
        Ok(())
    }

    /// Drops from the relay's copy the changes pruned here (store::prune) whose replacements it already has. A relay
    /// deployed before 1.5.10 has no `prune` (404): the queue is kept and asked again in six hours. Never fails a round.
    async fn send_prunes(&self, team: &Team, c: &tokio_postgres::Client) {
        use std::sync::atomic::Ordering;
        if self.prune_off_until.load(Ordering::Relaxed) > now_ms() {
            return;
        }
        for _ in 0..20 {
            let Ok(keys) = store::relay_prunable(c, 1000).await else { return };
            if keys.is_empty() {
                return;
            }
            let body = json!({ "changes": keys.iter().map(|(o, h)| json!({ "origin": o, "hlc": h })).collect::<Vec<_>>() });
            match self.call(team, "prune", &body).await {
                Ok(_) => {
                    if store::relay_pruned(c, &keys).await.is_err() {
                        return;
                    }
                }
                Err(_) => {
                    if self.facts().last_status == Some(404) {
                        self.prune_off_until.store(now_ms() + 6 * 3_600_000, Ordering::Relaxed);
                    }
                    self.with(|f| f.last_status = None);
                    return;
                }
            }
        }
    }

    /// One round: push, then pull. Returns (pushed, applied here). Fails if the relay can't be reached.
    pub async fn round(&self) -> Result<(usize, usize), String> {
        let Some(team) = (self.team)() else { return Ok((0, 0)) };
        let r = self.round_inner(&team).await;
        self.with(|f| {
            f.transfer = None;
            match &r {
                Ok(_) => {
                    f.last_ok = Some(now_ms());
                    f.last_error = None;
                    f.last_error_at = None;
                }
                Err(e) => {
                    if f.last_error.is_none() {
                        f.last_error_at = Some(now_ms());
                    }
                    f.last_error = Some(e.clone());
                }
            }
        });
        r
    }

    async fn round_inner(&self, team: &Team) -> Result<(usize, usize), String> {
        let key = crypto::sync_key(&team.team_id, &team.team_key)?;
        // Changes sealed before the team's key last changed are still on the relay: opened with the earlier keys.
        let keys = crypto::sync_keys(team)?;
        // After a failed round, a cheap check first: reading and sealing a batch that can't be sent filled memory
        // while the relay was out of reach.
        if self.facts().last_error.is_some() {
            self.reachable().await?;
        }
        let c = self.db.client().await.map_err(|e| e.message)?;
        let mut pushed = 0usize;
        for i in 0..1000 {
            // Up to 500 changes and about PUSH_BATCH_BYTES of row data per push (always at least one change).
            let batch = store::query(
                &c,
                "select seq::text, hlc, origin, tbl, pk, op, row, cols, prev from (
                   select c.seq, c.hlc, c.origin, c.tbl, c.pk, c.op, c.row, c.cols, c.prev,
                          sum(octet_length(c.row::text)) over (order by c.seq) as run, row_number() over (order by c.seq) as rn
                     from (select * from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1) order by seq limit 500) c
                 ) t where rn = 1 or run <= $1 order by seq",
                &[p(PUSH_BATCH_BYTES.to_string())],
            )
            .await
            .map_err(|e| e.message)?;
            if batch.is_empty() {
                break;
            }
            if i == 0 {
                let total = store::query_one(&c, "select count(*)::int as n from climbos_sync.changes where seq > (select cloud_seq from climbos_sync.state where id = 1)", &[]).await.map_err(|e| e.message)?.map(|r| store::int(&r, "n")).unwrap_or(0);
                self.with(|f| f.transfer = Some(RelayTransfer { direction: "send".into(), done: 0, total: Some(total.max(0) as u64), started_at: now_ms(), by_type: BTreeMap::new() }));
            }
            let mut sealed = Vec::with_capacity(batch.len());
            for r in &batch {
                let tbl = store::text(r, "tbl").unwrap_or_default();
                self.with(|f| {
                    if let Some(t) = f.transfer.as_mut() {
                        *t.by_type.entry(tbl.clone()).or_insert(0) += 1;
                    }
                });
                let body = Body {
                    tbl,
                    pk: r.get("pk").cloned().unwrap_or(Value::Null),
                    op: store::text(r, "op").unwrap_or_default(),
                    row: r.get("row").cloned().filter(|v| !v.is_null()),
                    cols: r.get("cols").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()),
                    prev: store::text(r, "prev"),
                };
                sealed.push(Sealed { origin: store::text(r, "origin").unwrap_or_default(), hlc: store::text(r, "hlc").unwrap_or_default(), blob: crypto::seal(&key, &body)? });
            }
            let out = self.call(team, "push", &json!({ "changes": sealed })).await?;
            let last = store::text(batch.last().expect("a batch"), "seq").unwrap_or_default();
            store::execute(&c, "update climbos_sync.state set cloud_seq = $1::bigint where id = 1", &[p(last)]).await.map_err(|e| e.message)?;
            if let Some(mine) = out.get("vector").and_then(|v| v.get(&team.device_id)).and_then(Value::as_str) {
                store::execute(&c, "insert into climbos_sync.acks (peer, hlc) values ('cloud', $1) on conflict (peer) do update set hlc = greatest(climbos_sync.acks.hlc, excluded.hlc), at = now()", &[p(mine)]).await.map_err(|e| e.message)?;
            }
            pushed += batch.len();
            self.with(|f| {
                if let Some(t) = f.transfer.as_mut() {
                    t.done = pushed as u64;
                }
            });
        }
        self.with(|f| f.transfer = None);
        self.send_prunes(team, &c).await;
        let mut applied = 0usize;
        for _ in 0..1000 {
            let vector = store::my_vector(&c).await.map_err(|e| e.message)?;
            let out = self.call(team, "pull", &json!({ "vector": vector, "limit": 500 })).await?;
            let changes: Vec<Sealed> = serde_json::from_value(out.get("changes").cloned().unwrap_or(json!([]))).map_err(|e| format!("climbOS cloud sent something unexpected: {e}"))?;
            let more = out.get("more").and_then(Value::as_bool).unwrap_or(false);
            let mut opened = Vec::with_capacity(changes.len());
            for s in &changes {
                let (b, _): (Body, usize) = crypto::open_any(&keys, &s.blob)?;
                opened.push(Change { hlc: s.hlc.clone(), origin: s.origin.clone(), tbl: b.tbl, pk: b.pk, op: b.op, row: b.row, cols: b.cols, prev: b.prev });
            }
            if !opened.is_empty() {
                self.with(|f| {
                    let t = f.transfer.get_or_insert_with(|| RelayTransfer { direction: "receive".into(), done: 0, total: None, started_at: now_ms(), by_type: BTreeMap::new() });
                    for ch in &opened {
                        *t.by_type.entry(ch.tbl.clone()).or_insert(0) += 1;
                    }
                });
            }
            applied += store::apply_changes(&c, &opened).await.map_err(|e| e.message)?;
            self.with(|f| {
                if let Some(t) = f.transfer.as_mut() {
                    t.done += opened.len() as u64;
                }
            });
            if !more {
                break;
            }
        }
        Ok((pushed, applied))
    }
}

// ---------------------------------------------------------------- pairing across networks

fn offer_hash(code: &str) -> String {
    crypto::hex(&crypto::sha256(format!("climbos-pair-relay:{}", crypto::normalise_code(code)).as_bytes()))
}

const OFFER_SALT: &str = "climbos-relay-offer";

/// Leaves the team's shared settings (team.json without the device id) on the relay, sealed with a key only `code`
/// opens, for a Mac on another network.
pub async fn offer_pairing(relay_url: &str, code: &str, expires_at: u64, shared: &Map<String, Value>) -> Result<(), String> {
    let blob = crypto::seal(&crypto::pairing_key(code, OFFER_SALT), shared)?;
    let res = http_client()
        .post(format!("{}/v1/pair/{}/offer", relay_url.trim_end_matches('/'), offer_hash(code)))
        .header("content-type", "application/json")
        .body(json!({ "blob": blob, "expiresAt": expires_at }).to_string())
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(fetch_error)?;
    if !res.status().is_success() {
        return Err(format!("climbOS cloud answered {}", res.status().as_u16()));
    }
    Ok(())
}

/// Takes (once) the team settings an owner's Mac left on the relay for `code`.
pub async fn take_pairing(relay_url: &str, code: &str) -> Result<Map<String, Value>, String> {
    let res = http_client().post(format!("{}/v1/pair/{}/take", relay_url.trim_end_matches('/'), offer_hash(code))).body("{}").timeout(Duration::from_secs(10)).send().await.map_err(fetch_error)?;
    if res.status().as_u16() == 404 {
        return Err("That code didn't work. Check it, or ask for a new one.".into());
    }
    if !res.status().is_success() {
        return Err(format!("climbOS cloud answered {}", res.status().as_u16()));
    }
    let v: Value = serde_json::from_str(&res.text().await.map_err(fetch_error)?).map_err(|e| e.to_string())?;
    crypto::open(&crypto::pairing_key(code, OFFER_SALT), v.get("blob").and_then(Value::as_str).unwrap_or_default())
}

#[cfg(test)]
pub(crate) mod fake {
    //! A relay on 127.0.0.1 that follows apps/relay/src/index.ts's rules for push, pull, lease, health and pairing
    //! (the same checks on ids, HLCs and tokens), for tests. Never the real relay.
    use super::*;
    use crate::sync::lan::{read_request, write_response_typed};
    use std::net::TcpListener;

    #[derive(Default)]
    pub struct Store {
        pub token_hash: Option<String>,
        pub changes: Vec<Sealed>,
        pub meta: std::collections::HashMap<String, String>,
        pub offers: std::collections::HashMap<String, String>,
        /// Every call's path, for tests that count them.
        pub calls: Vec<String>,
        /// Answer every team call with this status (an outage).
        pub fail_with: Option<u16>,
        /// The team budget's ledger (budget_* actions, api/budget.rs).
        pub budget: crate::api::budget::fake::Ledger,
        /// A relay deployed before `prune` existed.
        pub no_prune: bool,
        /// Old token hash → the change-of-key record that retired it (`rotate`).
        pub retired: std::collections::HashMap<String, String>,
        /// Cloud copies of backups (R2 in the real relay): name → (bytes, metadata).
        pub copies: std::collections::BTreeMap<String, (Vec<u8>, Value)>,
        /// Multipart uploads in progress: id → (name, metadata, parts).
        pub uploads: std::collections::HashMap<String, Upload>,
    }

    /// A multipart upload in progress: name, metadata, parts.
    pub type Upload = (String, Value, std::collections::BTreeMap<u32, Vec<u8>>);

    pub struct FakeRelay {
        pub url: String,
        pub store: Arc<Mutex<Store>>,
    }

    fn valid_id(s: &str) -> bool {
        (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }

    fn valid_hlc(s: &str) -> bool {
        let parts: Vec<&str> = s.splitn(3, '-').collect();
        parts.len() == 3 && parts[0].len() == 15 && parts[0].bytes().all(|b| b.is_ascii_digit()) && parts[1].len() == 6 && parts[1].bytes().all(|b| b.is_ascii_digit()) && valid_id(parts[2])
    }

    fn vector(st: &Store) -> Map<String, Value> {
        let mut m: Map<String, Value> = Map::new();
        for c in &st.changes {
            let cur = m.get(&c.origin).and_then(Value::as_str).unwrap_or("").to_string();
            if c.hlc > cur {
                m.insert(c.origin.clone(), Value::String(c.hlc.clone()));
            }
        }
        m
    }

    pub fn answer(st: &mut Store, method: &str, path: &str, auth: Option<&str>, body: &str) -> (u16, Value) {
        st.calls.push(path.to_string());
        if path == "/health" {
            return (200, json!({ "ok": true }));
        }
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        if parts.len() == 4 && parts[0] == "v1" && parts[1] == "pair" && method == "POST" {
            let v: Value = serde_json::from_str(body).unwrap_or(json!({}));
            if parts[3] == "offer" {
                st.offers.insert(parts[2].to_string(), v["blob"].as_str().unwrap_or("").to_string());
                return (200, json!({ "ok": true }));
            }
            return match st.offers.remove(parts[2]) {
                Some(blob) => (200, json!({ "blob": blob })),
                None => (404, json!({ "error": "No such code" })),
            };
        }
        if parts.len() != 4 || parts[0] != "v1" || parts[1] != "teams" || method != "POST" {
            return (404, json!({ "error": "Not found" }));
        }
        if let Some(s) = st.fail_with {
            return (s, json!({ "error": "down" }));
        }
        let token = auth.unwrap_or("").trim_start_matches("Bearer ").to_string();
        if token.len() < 32 {
            return (401, json!({ "error": "Missing team token" }));
        }
        let hash = crypto::hex(&crypto::sha256(token.as_bytes()));
        match &st.token_hash {
            None if parts[3] != "push" => return (404, json!({ "error": "No such team yet" })),
            None => st.token_hash = Some(hash),
            Some(h) if *h != hash => {
                return match st.retired.get(&hash) {
                    Some(r) => (410, json!({ "error": "The team's key changed", "rotated": r })),
                    None => (403, json!({ "error": "Wrong team token" })),
                };
            }
            _ => {}
        }
        let input: Value = serde_json::from_str(body).unwrap_or(json!({}));
        match parts[3] {
            "rotate" => {
                let (new, record) = (input["tokenHash"].as_str().unwrap_or(""), input["record"].as_str().unwrap_or(""));
                if new.len() != 64 || record.is_empty() || Some(new) == st.token_hash.as_deref() {
                    return (400, json!({ "error": "Bad rotation" }));
                }
                let old = st.token_hash.replace(new.to_string()).unwrap_or_default();
                st.retired.insert(old, record.to_string());
                (200, json!({ "ok": true }))
            }
            "backup_claim" => {
                let (device, day) = (input["device"].as_str().unwrap_or(""), input["day"].as_str().unwrap_or(""));
                let key = format!("backup_claim:{day}");
                let now = now_ms();
                let cur = st.meta.get(&key).cloned().unwrap_or_default();
                let mut f = cur.split('|');
                let (holder, until, done) = (f.next().unwrap_or("").to_string(), f.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0), f.next() == Some("done"));
                if holder.is_empty() || holder == device || (!done && until < now) {
                    if !(holder == device && done) {
                        st.meta.insert(key, format!("{device}|{}|", now + input["ttlMs"].as_u64().unwrap_or(7_200_000)));
                    }
                    return (200, json!({ "granted": !(holder == device && done), "holder": device, "done": holder == device && done }));
                }
                (200, json!({ "granted": false, "holder": holder, "done": done }))
            }
            "backup_done" => {
                let (device, day) = (input["device"].as_str().unwrap_or(""), input["day"].as_str().unwrap_or(""));
                st.meta.insert(format!("backup_claim:{day}"), format!("{device}|0|done"));
                (200, json!({ "ok": true }))
            }
            "push" => {
                let changes: Vec<Sealed> = serde_json::from_value(input["changes"].clone()).unwrap_or_default();
                if changes.is_empty() || changes.len() > 1000 {
                    return (400, json!({ "error": "Send 1 to 1000 changes" }));
                }
                let mut stored = 0;
                for c in changes {
                    if !valid_id(&c.origin) || !valid_hlc(&c.hlc) || c.blob.len() > 512 * 1024 {
                        return (400, json!({ "error": "Bad change" }));
                    }
                    if st.changes.iter().any(|x| x.origin == c.origin && x.hlc == c.hlc) {
                        continue;
                    }
                    st.changes.push(c);
                    stored += 1;
                }
                (200, json!({ "stored": stored, "vector": vector(st) }))
            }
            "pull" => {
                let vec = input["vector"].as_object().cloned().unwrap_or_default();
                let n = input["limit"].as_u64().unwrap_or(500).clamp(1, 1000) as usize;
                let mut rows: Vec<&Sealed> = st.changes.iter().filter(|c| match vec.get(&c.origin).and_then(Value::as_str) {
                    Some(h) if valid_hlc(h) => c.hlc.as_str() > h,
                    _ => true,
                }).collect();
                rows.sort_by(|a, b| a.hlc.cmp(&b.hlc));
                let more = rows.len() > n;
                (200, json!({ "changes": rows.into_iter().take(n).collect::<Vec<_>>(), "more": more }))
            }
            "lease" => {
                let device = input["device"].as_str().unwrap_or("").to_string();
                if !valid_id(&device) {
                    return (400, json!({ "error": "Bad device" }));
                }
                let preferred = input["preferred"].as_bool().unwrap_or(false);
                let now = now_ms();
                let holder = st.meta.get("lease_holder").cloned().unwrap_or_default();
                let until: u64 = st.meta.get("lease_until").and_then(|v| v.parse().ok()).unwrap_or(0);
                let waiting = st.meta.get("preferred_waiting").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0) + 45_000 > now;
                let free = holder.is_empty() || until < now || holder == device;
                if free && !preferred && waiting && holder == device {
                    st.meta.insert("lease_holder".into(), String::new());
                    st.meta.insert("lease_until".into(), "0".into());
                    return (200, json!({ "granted": false, "holder": "", "until": 0 }));
                }
                if free && !(waiting && !preferred && holder != device) {
                    let ttl = input["ttlMs"].as_u64().unwrap_or(60_000).clamp(10_000, 300_000);
                    st.meta.insert("lease_holder".into(), device.clone());
                    st.meta.insert("lease_until".into(), (now + ttl).to_string());
                    if preferred {
                        st.meta.insert("preferred_waiting".into(), "0".into());
                    }
                    return (200, json!({ "granted": true, "holder": device, "until": now + ttl }));
                }
                if preferred {
                    st.meta.insert("preferred_waiting".into(), now.to_string());
                }
                (200, json!({ "granted": false, "holder": holder, "until": until }))
            }
            "prune" if st.no_prune => (404, json!({ "error": "Not found" })),
            "prune" => {
                let keys = input["changes"].as_array().cloned().unwrap_or_default();
                if keys.is_empty() || keys.len() > 1000 {
                    return (400, json!({ "error": "Send 1 to 1000 changes" }));
                }
                let before = st.changes.len();
                for k in &keys {
                    let (o, h) = (k["origin"].as_str().unwrap_or(""), k["hlc"].as_str().unwrap_or(""));
                    if !valid_id(o) || !valid_hlc(h) {
                        return (400, json!({ "error": "Bad change" }));
                    }
                    st.changes.retain(|x| !(x.origin == o && x.hlc == h));
                }
                (200, json!({ "removed": before - st.changes.len() }))
            }
            a if a.starts_with("budget_") => st.budget.answer(a, &input),
            _ => (200, json!({ "changes": st.changes.len(), "vector": vector(st) })),
        }
    }

    impl FakeRelay {
        pub fn start() -> FakeRelay {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
            let store = Arc::new(Mutex::new(Store::default()));
            let s = store.clone();
            std::thread::spawn(move || {
                for stream in listener.incoming() {
                    let Ok(stream) = stream else { continue };
                    let s = s.clone();
                    std::thread::spawn(move || {
                        let Some((method, path, body, auth)) = read_with_auth(&stream) else { return };
                        if path.contains("/backups/") {
                            let (status, ctype, out) = answer_backup(&mut s.lock().unwrap(), &path, auth.as_deref(), &body);
                            write_bytes(stream, status, ctype, &out);
                            return;
                        }
                        let (status, v) = answer(&mut s.lock().unwrap(), &method, &path, auth.as_deref(), &String::from_utf8_lossy(&body));
                        write_response_typed(stream, status, "application/json", &v.to_string());
                    });
                }
            });
            FakeRelay { url, store }
        }
    }

    fn write_bytes(mut stream: std::net::TcpStream, status: u16, ctype: &str, body: &[u8]) {
        use std::io::Write;
        let head = format!("HTTP/1.1 {status} X\r\ncontent-type: {ctype}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(body);
        let _ = stream.flush();
    }

    fn query(path: &str, key: &str) -> Option<String> {
        path.split_once('?')?.1.split('&').find_map(|kv| kv.split_once('=').filter(|(k, _)| *k == key).map(|(_, v)| v.to_string()))
    }

    /// apps/relay/src/backups.ts's routes over the team token: start, part, complete, abort, list, get, delete.
    pub fn answer_backup(st: &mut Store, path: &str, auth: Option<&str>, body: &[u8]) -> (u16, &'static str, Vec<u8>) {
        st.calls.push(path.to_string());
        let j = |status: u16, v: Value| (status, "application/json", v.to_string().into_bytes());
        if let Some(s) = st.fail_with {
            return j(s, json!({ "error": "down" }));
        }
        let token = auth.unwrap_or("").trim_start_matches("Bearer ").to_string();
        let hash = crypto::hex(&crypto::sha256(token.as_bytes()));
        if st.token_hash.as_deref() != Some(hash.as_str()) {
            return match st.retired.get(&hash) {
                Some(r) => j(410, json!({ "rotated": r })),
                None => j(403, json!({ "error": "Wrong team token" })),
            };
        }
        let op = path.split('?').next().unwrap_or("").rsplit('/').next().unwrap_or("");
        let input: Value = serde_json::from_slice(body).unwrap_or(json!({}));
        let name_ok = |n: &str| n.len() == 15 && n.ends_with(".cbak");
        match op {
            "start" => {
                let name = input["name"].as_str().unwrap_or("").to_string();
                if !name_ok(&name) {
                    return j(400, json!({ "error": "Bad name" }));
                }
                let id = crypto::hex(&crypto::random_bytes(8));
                st.uploads.insert(id.clone(), (name, input["meta"].clone(), Default::default()));
                j(200, json!({ "uploadId": id }))
            }
            "part" => {
                let (Some(id), Some(n)) = (query(path, "upload"), query(path, "n").and_then(|n| n.parse::<u32>().ok())) else { return j(400, json!({ "error": "Bad part" })) };
                let Some(u) = st.uploads.get_mut(&id) else { return j(404, json!({ "error": "No such upload" })) };
                u.2.insert(n, body.to_vec());
                j(200, json!({ "partNumber": n, "etag": format!("e{n}") }))
            }
            "complete" => {
                let id = input["uploadId"].as_str().unwrap_or("");
                let Some((name, meta, parts)) = st.uploads.remove(id) else { return j(404, json!({ "error": "No such upload" })) };
                let all: Vec<u8> = parts.into_values().flatten().collect();
                let size = all.len();
                st.copies.insert(name, (all, meta));
                j(200, json!({ "ok": true, "size": size }))
            }
            "abort" => {
                st.uploads.remove(input["uploadId"].as_str().unwrap_or(""));
                j(200, json!({ "ok": true }))
            }
            "list" => j(200, json!({ "copies": st.copies.iter().map(|(n, (b, m))| json!({ "name": n, "size": b.len(), "uploaded": now_ms(), "meta": m })).collect::<Vec<_>>() })),
            "get" => match query(path, "name").and_then(|n| st.copies.get(&n)) {
                Some((b, _)) => (200, "application/octet-stream", b.clone()),
                None => j(404, json!({ "error": "No such copy" })),
            },
            "delete" => {
                let names: Vec<String> = serde_json::from_value(input["names"].clone()).unwrap_or_default();
                for n in &names {
                    st.copies.remove(n);
                }
                j(200, json!({ "deleted": names.len() }))
            }
            _ => j(404, json!({ "error": "Not found" })),
        }
    }

    /// read_request plus the authorization header (the relay needs it).
    fn read_with_auth(stream: &std::net::TcpStream) -> Option<(String, String, Vec<u8>, Option<String>)> {
        use std::io::{BufRead, BufReader, Read};
        let _ = read_request; // the LAN server's reader has no headers; this one keeps authorization
        stream.set_read_timeout(Some(Duration::from_secs(30))).ok()?;
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line).ok()?;
        let mut parts = line.split_whitespace();
        let method = parts.next()?.to_string();
        let path = parts.next()?.to_string();
        let (mut length, mut auth) = (0usize, None);
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h).ok()? == 0 {
                return None;
            }
            let h = h.trim_end();
            if h.is_empty() {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                if k.eq_ignore_ascii_case("content-length") {
                    length = v.trim().parse().ok()?;
                } else if k.eq_ignore_ascii_case("authorization") {
                    auth = Some(v.trim().to_string());
                }
            }
        }
        let mut body = vec![0u8; length];
        reader.read_exact(&mut body).ok()?;
        Some((method, path, body, auth))
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeRelay;
    use super::*;
    use crate::sync::testing::Macs;

    #[test]
    fn two_macs_sync_through_the_relay_and_share_one_lease() {
        let Some(m) = Macs::start_with(2, "create table public.sync_companies (id int primary key, name text not null, notes text)") else { return };
        let relay = FakeRelay::start();
        tauri::async_runtime::block_on(async {
            let team = crypto::new_team("aaaa000000000001", "c", "u", None);
            let mut clouds = Vec::new();
            for (i, id) in ["aaaa000000000001", "bbbb000000000002"].iter().enumerate() {
                let c = m.services[i].client().await.unwrap();
                store::install(&c, id).await.unwrap();
                // The migrations' own rows are the same on every Mac: each starts with an empty log, as a joining Mac does.
                store::reset_log(&c).await.unwrap();
                let t = Team { device_id: id.to_string(), ..team.clone() };
                let url = relay.url.clone();
                let cloud = CloudRelay::new(m.services[i].clone(), Arc::new(move || Some(t.clone())), Arc::new(move || url.clone()));
                cloud.install().await.unwrap();
                clouds.push(cloud);
            }
            let a = m.services[0].client().await.unwrap();
            a.batch_execute("insert into public.sync_companies select g, 'Company ' || g, repeat('x', 20000) from generate_series(1, 120) g").await.unwrap();
            let (pushed, _) = clouds[0].round().await.unwrap();
            assert_eq!(pushed, 120);
            // About a megabyte per push: 20 KB rows, so several pushes.
            assert!(relay.store.lock().unwrap().calls.iter().filter(|c| c.ends_with("/push")).count() >= 3);
            assert_eq!(store::pending_count(&a).await.unwrap(), 0);
            let (_, applied) = clouds[1].round().await.unwrap();
            assert_eq!(applied, 120);
            let b = m.services[1].client().await.unwrap();
            assert_eq!(store::int(&store::query_one(&b, "select count(*)::int as n from public.sync_companies", &[]).await.unwrap().unwrap(), "n"), 120);
            assert!(clouds[1].facts().last_ok.is_some());

            // The chosen sending Mac gets the lease; the other waits.
            assert!(clouds[0].lease(true, 60_000).await.unwrap().granted);
            let other = clouds[1].lease(false, 60_000).await.unwrap();
            assert!(!other.granted);
            assert_eq!(other.holder, "aaaa000000000001");

            // An outage: the round fails with the relay's status, then only /health is tried until it answers.
            relay.store.lock().unwrap().fail_with = Some(503);
            a.batch_execute("update public.sync_companies set name = 'x' where id = 1").await.unwrap();
            assert_eq!(clouds[0].round().await.unwrap_err(), "climbOS cloud answered 503");
            assert_eq!(clouds[0].facts().last_status, Some(503));
            relay.store.lock().unwrap().fail_with = None;
            relay.store.lock().unwrap().calls.clear();
            clouds[0].round().await.unwrap();
            assert_eq!(relay.store.lock().unwrap().calls.first().map(String::as_str), Some("/health"));
            assert!(clouds[0].facts().last_error.is_none());
        });
    }

    #[test]
    fn a_relay_out_of_reach_is_said_plainly() {
        let Some(m) = Macs::start(1) else { return };
        tauri::async_runtime::block_on(async {
            let c = m.services[0].client().await.unwrap();
            store::install(&c, "aaaa000000000001").await.unwrap();
            let team = crypto::new_team("aaaa000000000001", "c", "u", None);
            // A closed port: never the real relay.
            let cloud = CloudRelay::new(m.services[0].clone(), Arc::new(move || Some(team.clone())), Arc::new(|| "http://127.0.0.1:9".into()));
            cloud.install().await.unwrap();
            let e = cloud.round().await.unwrap_err();
            assert!(e.starts_with("fetch failed"), "{e}");
            assert_eq!(super::super::center_core::plain_sync_error(Some(&e), None).unwrap(), "Can't reach the climbOS cloud. Check this Mac's internet connection; your work is saved here and syncs when it's back.");
        });
    }

    #[test]
    fn pairing_offers_are_taken_once() {
        let relay = FakeRelay::start();
        tauri::async_runtime::block_on(async {
            let mut shared = Map::new();
            shared.insert("teamId".into(), json!("t"));
            offer_pairing(&relay.url, "ab12-cd34", now_ms() + 60_000, &shared).await.unwrap();
            assert_eq!(take_pairing(&relay.url, "AB12CD34").await.unwrap(), shared);
            assert_eq!(take_pairing(&relay.url, "AB12CD34").await.unwrap_err(), "That code didn't work. Check it, or ask for a new one.");
        });
    }
}
