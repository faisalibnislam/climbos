//! Sync over the local network: the Rust side of apps/mac/src/engine/sync/lan-core.ts and src/window/lan.ts, with the
//! same protocol, so 1.2.x Macs (TypeScript in the background window) and 1.5 Macs find and sync with each other.
//! - Each Mac announces itself over mDNS as `_climbos._tcp` with TXT `device` (its id) and `team` (the team's public
//!   tag), and listens on a random TCP port on every interface.
//! - A teammate POSTs `/sync/pull` with a body sealed with the team's sync key: `{from, vector}`; the answer is sealed
//!   too: `{changes, more}` (up to 2,000 changes the asker hasn't seen). Other computers on the network can't read or
//!   inject changes.
//! - Pulling notes what the asker already has of this Mac's changes (`climbos_sync.acks`) and when it last came by
//!   (`climbos_sync.seen`).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::crypto::{self, Team};
use super::store::{self, Change};
use crate::db::{DbError, Service};

pub const LAN_SERVICE: &str = "climbos";
/// Changes per answer (lan-core.ts's changesSince default).
pub const PULL_LIMIT: usize = 2000;
const MAX_BODY: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq)]
pub struct Peer {
    pub device_id: String,
    pub host: String,
    pub port: u16,
    pub team: String,
}

#[derive(Serialize, Deserialize)]
struct PullRequest {
    from: String,
    vector: Map<String, Value>,
}

#[derive(Serialize, Deserialize)]
struct PullResponse {
    changes: Vec<Change>,
    more: bool,
}

// ---------------------------------------------------------------- mDNS

/// A service another Mac announced.
#[derive(Debug, Clone)]
pub enum MdnsEvent {
    Found { fullname: String, host: String, addresses: Vec<String>, port: u16, txt: HashMap<String, String> },
    Lost { fullname: String },
}

pub type MdnsListener = Arc<dyn Fn(MdnsEvent) + Send + Sync>;

/// Announcing this Mac and finding the others (the app's mdns.rs; tests use [`MemoryMdns`]).
pub trait Mdns: Send + Sync {
    fn announce(&self, name: &str, port: u16, txt: &HashMap<String, String>) -> Result<(), String>;
    fn stop_announce(&self) -> Result<(), String>;
    fn browse(&self, on: MdnsListener) -> Result<(), String>;
    fn stop_browse(&self) -> Result<(), String>;
}

/// mdns.rs (mdns-sd), on the real network.
pub struct SystemMdns;

impl Mdns for SystemMdns {
    fn announce(&self, name: &str, port: u16, txt: &HashMap<String, String>) -> Result<(), String> {
        crate::mdns::announce(&json!({ "type": LAN_SERVICE, "name": name, "port": port, "txt": txt })).map(|_| ())
    }
    fn stop_announce(&self) -> Result<(), String> {
        crate::mdns::stop_announce().map(|_| ())
    }
    fn browse(&self, on: MdnsListener) -> Result<(), String> {
        crate::mdns::browse_with(
            &json!({ "type": LAN_SERVICE }),
            Arc::new(move |v: Value| {
                let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
                match v.get("kind").and_then(Value::as_str) {
                    Some("found") => on(MdnsEvent::Found {
                        fullname: s("fullname"),
                        host: s("host"),
                        addresses: v.get("addresses").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default(),
                        port: v.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).unwrap_or(0),
                        txt: v.get("txt").and_then(Value::as_object).map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default(),
                    }),
                    Some("lost") => on(MdnsEvent::Lost { fullname: s("fullname") }),
                    _ => {}
                }
            }),
        )
        .map(|_| ())
    }
    fn stop_browse(&self) -> Result<(), String> {
        crate::mdns::stop_browse(&json!({ "type": LAN_SERVICE })).map(|_| ())
    }
}

/// An in-process network for tests: every announcement reaches every browser (mdns.ts's memoryMdns).
#[derive(Clone, Default)]
pub struct MemoryNetwork {
    inner: Arc<Mutex<MemoryInner>>,
}

#[derive(Default)]
struct MemoryInner {
    announced: HashMap<usize, MdnsEvent>,
    browsers: HashMap<usize, MdnsListener>,
    next: usize,
}

pub struct MemoryMdns {
    net: MemoryNetwork,
    id: usize,
}

impl MemoryNetwork {
    pub fn transport(&self) -> Arc<dyn Mdns> {
        let mut g = self.inner.lock().unwrap();
        g.next += 1;
        Arc::new(MemoryMdns { net: self.clone(), id: g.next })
    }
}

impl Mdns for MemoryMdns {
    fn announce(&self, name: &str, port: u16, txt: &HashMap<String, String>) -> Result<(), String> {
        let ev = MdnsEvent::Found { fullname: format!("{name}._climbos._tcp.local."), host: "localhost".into(), addresses: vec!["127.0.0.1".into()], port, txt: txt.clone() };
        let browsers: Vec<(usize, MdnsListener)> = {
            let mut g = self.net.inner.lock().unwrap();
            if let Some(MdnsEvent::Found { fullname, .. }) = g.announced.insert(self.id, ev.clone()) {
                let lost = MdnsEvent::Lost { fullname };
                let bs: Vec<_> = g.browsers.iter().map(|(k, v)| (*k, v.clone())).collect();
                drop(g);
                for (_, b) in &bs {
                    b(lost.clone());
                }
                self.net.inner.lock().unwrap().browsers.iter().map(|(k, v)| (*k, v.clone())).collect()
            } else {
                g.browsers.iter().map(|(k, v)| (*k, v.clone())).collect()
            }
        };
        for (_, b) in browsers {
            b(ev.clone());
        }
        Ok(())
    }
    fn stop_announce(&self) -> Result<(), String> {
        let (old, browsers) = {
            let mut g = self.net.inner.lock().unwrap();
            (g.announced.remove(&self.id), g.browsers.values().cloned().collect::<Vec<_>>())
        };
        if let Some(MdnsEvent::Found { fullname, .. }) = old {
            for b in browsers {
                b(MdnsEvent::Lost { fullname: fullname.clone() });
            }
        }
        Ok(())
    }
    fn browse(&self, on: MdnsListener) -> Result<(), String> {
        let existing: Vec<MdnsEvent> = {
            let mut g = self.net.inner.lock().unwrap();
            g.browsers.insert(self.id, on.clone());
            g.announced.values().cloned().collect()
        };
        for e in existing {
            on(e);
        }
        Ok(())
    }
    fn stop_browse(&self) -> Result<(), String> {
        self.net.inner.lock().unwrap().browsers.remove(&self.id);
        Ok(())
    }
}

// ---------------------------------------------------------------- the LAN sync

pub type Log = Arc<dyn Fn(&str) + Send + Sync>;

pub struct LanOptions {
    pub mdns: Option<Arc<dyn Mdns>>,
    /// Sync is paused on this Mac (the sync center): teammates' pulls are turned away until it resumes.
    pub paused: Arc<dyn Fn() -> bool + Send + Sync>,
    pub log: Log,
    /// Where the server listens: every interface in the app, 127.0.0.1 in tests.
    pub bind: String,
}

pub struct Lan {
    db: Arc<Service>,
    team: RwLock<Option<Team>>,
    tag: RwLock<Option<String>>,
    device_name: String,
    opts: LanOptions,
    pub peers: Mutex<HashMap<String, Peer>>,
    /// mDNS full name → device, so a "lost" removes the right peer.
    names: Mutex<HashMap<String, String>>,
    port: AtomicU16,
    stopped: AtomicBool,
    http: reqwest::Client,
    /// Where this Mac keeps its change-of-key records (sync/rotation.rs), to answer a teammate still on an old key.
    records_dir: RwLock<Option<std::path::PathBuf>>,
    /// A change-of-key record a teammate answered with (410): for the runtime.
    rotation: Mutex<Option<String>>,
}

impl Lan {
    pub fn new(db: Arc<Service>, team: Option<Team>, device_name: &str, opts: LanOptions) -> Arc<Lan> {
        let tag = team.as_ref().map(|t| crypto::team_tag(&t.team_id));
        Arc::new(Lan {
            db,
            team: RwLock::new(team),
            tag: RwLock::new(tag),
            device_name: device_name.to_string(),
            opts,
            peers: Mutex::new(HashMap::new()),
            names: Mutex::new(HashMap::new()),
            port: AtomicU16::new(0),
            stopped: AtomicBool::new(false),
            http: reqwest::Client::builder().no_proxy().build().expect("an HTTP client"),
            records_dir: RwLock::new(None),
            rotation: Mutex::new(None),
        })
    }

    pub fn set_records_dir(&self, dir: std::path::PathBuf) {
        *self.records_dir.write().unwrap_or_else(|e| e.into_inner()) = Some(dir);
    }

    /// A change-of-key record a teammate answered with since the last time this was asked.
    pub fn take_rotation(&self) -> Option<String> {
        self.rotation.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// The answer to a teammate whose request opened only with an earlier key (index `i`): the record that retired that
    /// key, and nothing else.
    fn retired_answer(&self, team: &Team, i: usize) -> (u16, String) {
        let dir = self.records_dir.read().unwrap_or_else(|e| e.into_inner()).clone();
        match dir.and_then(|d| super::rotation::record_for_key(&d, team, i)) {
            Some(r) => (410, json!({ "rotated": r }).to_string()),
            None => (403, String::new()),
        }
    }

    fn team(&self) -> Option<Team> {
        self.team.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn tag(&self) -> Option<String> {
        self.tag.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn port(&self) -> u16 {
        self.port.load(Ordering::SeqCst)
    }

    pub fn set_team(&self, team: Team) {
        *self.tag.write().unwrap_or_else(|e| e.into_inner()) = Some(crypto::team_tag(&team.team_id));
        *self.team.write().unwrap_or_else(|e| e.into_inner()) = Some(team);
        self.republish();
    }

    /// Listens for teammates and starts discovery.
    pub fn start(self: &Arc<Self>) -> Result<(), String> {
        let listener = TcpListener::bind(format!("{}:0", self.opts.bind)).map_err(|e| format!("Couldn't start local network sync: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        self.port.store(port, Ordering::SeqCst);
        let me = self.clone();
        std::thread::Builder::new()
            .name("climbos-lan".into())
            .spawn(move || {
                for stream in listener.incoming() {
                    if me.stopped.load(Ordering::SeqCst) {
                        break;
                    }
                    let Ok(stream) = stream else { continue };
                    let me = me.clone();
                    std::thread::spawn(move || me.serve_one(stream));
                }
            })
            .map_err(|e| e.to_string())?;
        let Some(mdns) = self.opts.mdns.clone() else {
            (self.opts.log)("local network discovery is off (no mDNS); syncing through the cloud only");
            return Ok(());
        };
        self.republish();
        let me = Arc::downgrade(self);
        if let Err(e) = mdns.browse(Arc::new(move |ev| {
            if let Some(me) = me.upgrade() {
                me.seen(ev);
            }
        })) {
            (self.opts.log)(&format!("couldn't look for other Macs on this network: {e}"));
        }
        Ok(())
    }

    fn republish(&self) {
        let (Some(mdns), port) = (self.opts.mdns.as_ref(), self.port()) else { return };
        if port == 0 {
            return;
        }
        let team = self.team();
        let mut txt = HashMap::new();
        txt.insert("device".to_string(), team.as_ref().map(|t| t.device_id.clone()).unwrap_or_default());
        txt.insert("team".to_string(), if team.is_some() { self.tag().unwrap_or_default() } else { String::new() });
        // mDNS names are at most 63 bytes: a long Mac name is shortened.
        let mut device: String = self.device_name.clone();
        while device.len() > 50 {
            device.pop();
        }
        let name = format!("climbOS {device} {}", crypto::hex(&crypto::random_bytes(2)));
        if let Err(e) = mdns.announce(&name, port, &txt) {
            (self.opts.log)(&format!("couldn't announce this Mac on the network: {e}"));
        }
    }

    fn seen(&self, ev: MdnsEvent) {
        match ev {
            MdnsEvent::Found { fullname, host, addresses, port, txt } => {
                let Some(device) = txt.get("device").filter(|d| !d.is_empty()).cloned() else { return };
                if self.team().is_some_and(|t| t.device_id == device) {
                    return;
                }
                let is_v4 = |a: &str| a.split('.').count() == 4 && a.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
                let host = addresses.iter().find(|a| is_v4(a)).or_else(|| addresses.first()).cloned().unwrap_or(host);
                if host.is_empty() || port == 0 {
                    return;
                }
                self.names.lock().unwrap_or_else(|e| e.into_inner()).insert(fullname, device.clone());
                let mut peers = self.peers.lock().unwrap_or_else(|e| e.into_inner());
                if !peers.contains_key(&device) {
                    (self.opts.log)(&format!("found Mac {device} at {host}:{port}"));
                }
                peers.insert(device.clone(), Peer { device_id: device, host, port, team: txt.get("team").cloned().unwrap_or_default() });
            }
            MdnsEvent::Lost { fullname } => {
                let mut names = self.names.lock().unwrap_or_else(|e| e.into_inner());
                let Some(id) = names.remove(&fullname) else { return };
                if names.values().any(|v| *v == id) {
                    return;
                }
                drop(names);
                if self.peers.lock().unwrap_or_else(|e| e.into_inner()).remove(&id).is_some() {
                    (self.opts.log)(&format!("Mac {id} left the network"));
                }
            }
        }
    }

    /// Teammates currently visible on this network.
    pub fn teammates(&self) -> Vec<Peer> {
        let (Some(_), Some(tag)) = (self.team(), self.tag()) else { return Vec::new() };
        let mut out: Vec<Peer> = self.peers.lock().unwrap_or_else(|e| e.into_inner()).values().filter(|p| p.team == tag).cloned().collect();
        out.sort_by(|a, b| a.device_id.cmp(&b.device_id));
        out
    }

    /// A peer to pull from that mDNS didn't announce (tests, and a Mac typed in by address).
    pub fn add_peer(&self, p: Peer) {
        self.peers.lock().unwrap_or_else(|e| e.into_inner()).insert(p.device_id.clone(), p);
    }

    /// Answers one request from a teammate (the server's whole job).
    pub async fn handle(&self, path: &str, body: &str) -> (u16, String) {
        let Some(team) = self.team() else { return (404, String::new()) };
        if path != "/sync/pull" && path != "/sync/hello" {
            return (404, String::new());
        }
        // Sealed with an earlier team key: a teammate who hasn't got the new key yet, or one who was removed. Either
        // way only the signed record goes back (sync/rotation.rs), never data.
        let Ok(keys) = crypto::sync_keys(&team) else { return (400, String::new()) };
        match crypto::open_any::<Value>(&keys, body) {
            Ok((_, i)) if i > 0 => return self.retired_answer(&team, i),
            Ok(_) if path == "/sync/hello" => return (200, crypto::seal(&keys[0], &json!({ "ok": true })).unwrap_or_default()),
            Ok(_) => {}
            Err(_) => return (400, String::new()),
        }
        if (self.opts.paused)() {
            return (503, String::new());
        }
        match self.answer_pull(&team, body).await {
            Ok(sealed) => (200, sealed),
            Err(_) => (400, String::new()),
        }
    }

    /// Asks each teammate on the network only whether the team's key changed (POST /sync/hello, no data): while
    /// nobody is signed in on this Mac, so a removed Mac still hears about its removal. Macs before 1.5.11 answer 404.
    pub async fn probe(&self) -> Option<String> {
        let team = self.team()?;
        let key = crypto::sync_key(&team.team_id, &team.team_key).ok()?;
        for p in self.teammates() {
            let body = crypto::seal(&key, &json!({ "from": team.device_id })).ok()?;
            if let Ok((410, text)) = self.post(&p, "/sync/hello", body).await {
                self.note_rotation(&text);
            }
        }
        self.take_rotation()
    }

    fn note_rotation(&self, text: &str) {
        if let Some(r) = serde_json::from_str::<Value>(text).ok().and_then(|v| v.get("rotated").and_then(Value::as_str).map(str::to_string)) {
            *self.rotation.lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
        }
    }

    async fn answer_pull(&self, team: &Team, body: &str) -> Result<String, String> {
        let key = crypto::sync_key(&team.team_id, &team.team_key)?;
        let ask: PullRequest = crypto::open(&key, body)?;
        let client = self.db.client().await.map_err(|e| e.message)?;
        let mine = ask.vector.get(&team.device_id).and_then(Value::as_str);
        store::note_peer(&client, &ask.from, mine).await.map_err(|e| e.message)?;
        let (changes, more) = store::changes_since(&client, &ask.vector, PULL_LIMIT).await.map_err(|e| e.message)?;
        crypto::seal(&key, &PullResponse { changes, more })
    }

    async fn post(&self, peer: &Peer, path: &str, body: String) -> Result<(u16, String), String> {
        let host = if peer.host.contains(':') { format!("[{}]", peer.host) } else { peer.host.clone() };
        let res = self
            .http
            .post(format!("http://{host}:{}{path}", peer.port))
            .header("content-type", "text/plain")
            .body(body)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        Ok((status, res.text().await.map_err(|e| e.to_string())?))
    }

    /// Pulls everything new from every teammate on the network: (teammates, changes applied).
    pub async fn pull_all(&self, on_applied: &(dyn Fn(&str, usize, usize) + Send + Sync)) -> Result<(usize, usize), DbError> {
        let Some(team) = self.team() else { return Ok((0, 0)) };
        let key = crypto::sync_key(&team.team_id, &team.team_key).map_err(DbError::msg)?;
        let peers = self.teammates();
        let mut applied = 0;
        for p in &peers {
            let r: Result<(), String> = async {
                for _ in 0..1000 {
                    let vector = {
                        let c = self.db.client().await.map_err(|e| e.message)?;
                        store::my_vector(&c).await.map_err(|e| e.message)?
                    };
                    let body = crypto::seal(&key, &PullRequest { from: team.device_id.clone(), vector })?;
                    let (status, text) = self.post(p, "/sync/pull", body).await?;
                    if status == 410 {
                        self.note_rotation(&text);
                    }
                    if status != 200 {
                        break;
                    }
                    let res: PullResponse = crypto::open(&key, &text)?;
                    let c = self.db.client().await.map_err(|e| e.message)?;
                    let n = store::apply_changes(&c, &res.changes).await.map_err(|e| e.message)?;
                    applied += n;
                    on_applied(&p.device_id, n, res.changes.len());
                    if !res.more {
                        break;
                    }
                }
                Ok(())
            }
            .await;
            if let Err(e) = r {
                (self.opts.log)(&format!("sync with {} failed: {e}", p.device_id));
            }
        }
        Ok((peers.len(), applied))
    }

    /// Stops discovery, withdraws the announcement and closes the server.
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        if let Some(m) = &self.opts.mdns {
            let _ = m.stop_browse();
            if self.port() != 0 {
                let _ = m.stop_announce();
            }
        }
        let port = self.port();
        if port != 0 {
            // Wakes the accept loop so it sees the stop.
            let _ = TcpStream::connect_timeout(&format!("127.0.0.1:{port}").parse().expect("an address"), Duration::from_millis(200));
        }
    }

    fn serve_one(&self, stream: TcpStream) {
        let Some((_method, path, body)) = read_request(&stream) else { return };
        let (status, text) = tauri::async_runtime::block_on(self.handle(&path, &String::from_utf8_lossy(&body)));
        write_response(stream, status, &text);
    }
}

/// One HTTP/1.1 request: method, path with query, body.
pub(crate) fn read_request(stream: &TcpStream) -> Option<(String, String, Vec<u8>)> {
    stream.set_read_timeout(Some(Duration::from_secs(30))).ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    let mut length = 0usize;
    let mut header_bytes = 0usize;
    loop {
        let mut h = String::new();
        let n = reader.read_line(&mut h).ok()?;
        header_bytes += n;
        if n == 0 || header_bytes > 64 * 1024 {
            return None;
        }
        let h = h.trim_end();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                length = v.trim().parse().ok()?;
            }
        }
    }
    if length > MAX_BODY {
        return None;
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    Some((method, path, body))
}

pub(crate) fn write_response_typed(mut stream: TcpStream, status: u16, content_type: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        410 => "Gone",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Status",
    };
    let head = format!("HTTP/1.1 {status} {reason}\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\ncache-control: no-store\r\nconnection: close\r\n\r\n", body.len());
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn write_response(stream: TcpStream, status: u16, body: &str) {
    write_response_typed(stream, status, "text/plain", body);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::testing::Macs;

    fn quiet() -> Log {
        Arc::new(|m| eprintln!("[lan] {m}"))
    }

    #[test]
    fn two_macs_find_each_other_and_sync_both_ways() {
        let Some(m) = Macs::start_with(3, "create table public.notes (id int primary key, body text, tags text[], meta jsonb)") else { return };
        tauri::async_runtime::block_on(async {
            let team = crypto::new_team("aaaa000000000001", "Y29ubmVjdGlvbnM=", "u", None);
            let net = MemoryNetwork::default();
            let mut lans = Vec::new();
            for (i, id) in ["aaaa000000000001", "bbbb000000000002", "cccc000000000003"].iter().enumerate() {
                let c = m.services[i].client().await.unwrap();
                store::install(&c, id).await.unwrap();
                // The migrations' own rows are the same on every Mac: each starts with an empty log, as a joining Mac does.
                store::reset_log(&c).await.unwrap();
                // The third Mac is in another team: it never syncs with these two.
                let t = if i < 2 { Team { device_id: id.to_string(), ..team.clone() } } else { crypto::new_team(id, "x", "y", None) };
                let lan = Lan::new(m.services[i].clone(), Some(t), &format!("Mac {i}"), LanOptions { mdns: Some(net.transport()), paused: Arc::new(|| false), log: quiet(), bind: "127.0.0.1".into() });
                lan.start().unwrap();
                lans.push(lan);
            }
            assert_eq!(lans[0].teammates().iter().map(|p| p.device_id.as_str()).collect::<Vec<_>>(), ["bbbb000000000002"]);
            assert!(lans[2].teammates().is_empty());

            let a = m.services[0].client().await.unwrap();
            a.batch_execute("insert into public.notes values (1, 'hello', '{a,b}', '{\"k\": [1, 2]}'), (2, 'gone', null, null); delete from public.notes where id = 2").await.unwrap();
            let (peers, applied) = lans[1].pull_all(&|_, _, _| {}).await.unwrap();
            assert_eq!(peers, 1);
            assert_eq!(applied, 3);
            let b = m.services[1].client().await.unwrap();
            let rows = store::query(&b, "select id, body, tags, meta from public.notes order by id", &[]).await.unwrap();
            assert_eq!(serde_json::to_value(&rows).unwrap(), json!([{ "id": 1, "body": "hello", "tags": ["a", "b"], "meta": { "k": [1, 2] } }]));
            // Pulled again: nothing new. A's log notes B came by and has A's changes.
            assert_eq!(lans[1].pull_all(&|_, _, _| {}).await.unwrap().1, 0);
            assert_eq!(store::pending_count(&a).await.unwrap(), 0);

            // B edits; A pulls it back. Last writer wins.
            b.batch_execute("update public.notes set body = 'from b' where id = 1").await.unwrap();
            assert_eq!(lans[0].pull_all(&|_, _, _| {}).await.unwrap().1, 1);
            let rows = store::query(&a, "select body from public.notes", &[]).await.unwrap();
            assert_eq!(rows[0]["body"], json!("from b"));

            // A body not sealed with the team's key is refused.
            assert_eq!(lans[2].handle("/sync/pull", "x").await.0, 400);
            for l in &lans {
                l.stop();
            }
        });
    }
}
