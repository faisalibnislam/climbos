//! Cloud copies of the team's backups (docs/gaps-2026-12.md G46; owner 2026-12-07: "encrypted R2 cloud copies,
//! 7 daily + 4 weekly, with Restore from cloud copy").
//!
//! Once a day one of the team's Macs takes the newest local backup's database dump (backups.rs, `db/postgres.dump`),
//! encrypts it on the Mac with a key derived from the team key, and uploads it through the team's relay
//! (apps/relay/src/backups.ts), which keeps it in R2 under the team's own prefix. The relay never sees the plaintext
//! or the key. Which Mac uploads is decided by the relay's daily claim (`backup_claim`), so only one does each day.
//! After an upload the Mac keeps the 7 newest daily copies and the newest copy of each of the 4 weeks before them,
//! and deletes the rest.
//!
//! Uploads are background work: the hourly housekeeping queues one after 3 am when no copy went up in 20 hours, and
//! the job waits when Background work is stopped (paused, too hot, battery under 10%) or the Mac is on battery
//! under 50%. "Upload now" (Owners and Admins) skips the power rule, as any job a person starts does.
//!
//! "Restore from cloud copy" (Owner only) downloads and decrypts a copy into `<data>/backups/cloud-copies/<day>/`,
//! with a progress bar; the database rollback (rollback.rs, `cloud_id`) then puts the database back from it, with its
//! usual confirmation and safety backup.
//!
//! The file format (`.cbak`):
//! `CLIMBOSBAK1\n` | header length (u32, big-endian) | header JSON | chunks.
//! Each chunk is `[u32 length][12-byte IV][AES-256-GCM ciphertext and tag]` of at most 4 MiB of the dump, with the
//! additional data `sha256(header) || chunk index (u64) || last (1 byte)`, so chunks can't be reordered, dropped,
//! cut short or moved between copies. The header names the key (`keyId`), so a copy made before a change of key
//! still opens with the team's earlier key (sync/crypto.rs `previous_keys`).

use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::backup_files::{mac_backup_root, read_snapshot_files};
use super::backups::{backup_root, list_backups};
use super::jobs::{audit, make_data_task, Ctx, Fail, QueueOpts, TaskFn};
use super::permissions::require_data_manager;
use super::pgdump::DUMP_FILE;
use super::rpc::Caller;
use super::util::{now_iso, now_ms, read_json, rm_rf, write_json_atomic};
use super::DataEnv;
use crate::sync::crypto::{self, Team};

pub const KIND: &str = "data_cloud_backup";
pub const NAMES: [&str; 4] = ["climbos_data_cloud_status", "climbos_data_cloud_list", "climbos_data_cloud_upload_now", "climbos_data_cloud_fetch"];

const MAGIC: &[u8] = b"CLIMBOSBAK1\n";
/// Plaintext bytes per encrypted chunk.
pub const CHUNK: usize = 4 * 1024 * 1024;
/// Bytes per upload request (the relay takes up to 90 MB).
pub const PART: u64 = 32 * 1024 * 1024;
/// Daily copies kept, then weekly ones.
pub const KEEP_DAILY: usize = 7;
pub const KEEP_WEEKLY: usize = 4;
/// Background uploads wait on battery under this.
pub const MIN_BATTERY: u8 = 50;
/// Housekeeping queues an upload after this local hour, when none went up for 20 hours.
pub const AFTER_HOUR: u32 = 3;
const EVERY_MS: i64 = 20 * 3_600_000;
const HEADER_MAX: usize = 64 * 1024;

// ---------------------------------------------------------------- what the environment gives

pub type TeamFn = Arc<dyn Fn() -> Option<Team> + Send + Sync>;
pub type UrlFn = Arc<dyn Fn() -> String + Send + Sync>;
pub type WaitFn = Arc<dyn Fn() -> Option<String> + Send + Sync>;

/// The team, its relay and the power rule (routes.rs fills them in from the runtime; tests use a fake relay).
#[derive(Clone)]
pub struct CloudDeps {
    pub team: TeamFn,
    pub relay_url: UrlFn,
    /// Why a background upload should wait now (None: go ahead).
    pub power_wait: WaitFn,
}

/// The power rule for background uploads: Background work's own stop (paused, too hot, battery under 10%), Low Power
/// Mode, or battery under [`MIN_BATTERY`].
pub fn upload_wait(decision: &crate::bgwork::Decision, inputs: &crate::bgwork::Inputs) -> Option<String> {
    use crate::compute::PowerSource;
    if decision.speed == crate::bgwork::Speed::Stopped {
        return Some(format!("{}.", decision.why.trim_end_matches('.')));
    }
    if matches!(inputs.power, PowerSource::Battery | PowerSource::Ups) {
        if inputs.low_power {
            return Some("Waiting: the Mac is in Low Power Mode.".into());
        }
        match inputs.battery_percent {
            Some(p) if p >= MIN_BATTERY => {}
            Some(p) => return Some(format!("Waiting: the Mac is on battery at {p}% (cloud copies wait under {MIN_BATTERY}% until it's plugged in).")),
            None => return Some("Waiting: the Mac is on battery.".into()),
        }
    }
    None
}

/// This Mac's power rule now.
pub fn power_wait_now() -> Option<String> {
    let s = crate::compute::status();
    let (decision, _) = crate::bgwork::now();
    upload_wait(&decision, &crate::bgwork::inputs_of(&s))
}

// ---------------------------------------------------------------- keys and the file format

fn backup_key(team_id: &str, team_key: &str) -> Result<[u8; 32], String> {
    Ok(crypto::hkdf32(&crypto::from_base64(team_key)?, team_id, "climbos-backup-v1"))
}

/// Names a team key without giving it away (16 hex letters).
pub fn key_id(team_id: &str, team_key: &str) -> Result<String, String> {
    let id = crypto::hkdf32(&crypto::from_base64(team_key)?, team_id, "climbos-backup-id-v1");
    Ok(crypto::hex(&crypto::sha256(&id))[..16].to_string())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub v: u32,
    pub key_id: String,
    pub chunk: u32,
    pub plain_bytes: u64,
    /// The dump's SHA-256 (hex).
    pub sha256: String,
    /// When the backup was taken (ISO).
    pub created: String,
    pub backup_id: String,
    pub epoch: u32,
}

fn aad(header_hash: &[u8], index: u64, last: bool) -> Vec<u8> {
    let mut a = header_hash.to_vec();
    a.extend_from_slice(&index.to_be_bytes());
    a.push(last as u8);
    a
}

fn chunks_for(plain: u64) -> u64 {
    plain.div_ceil(CHUNK as u64).max(1)
}

fn sha256_file(path: &Path, check: &dyn Fn() -> Result<(), String>) -> Result<(String, u64), String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0u8; 1024 * 1024];
    let mut n = 0u64;
    loop {
        check()?;
        let r = f.read(&mut buf).map_err(|e| e.to_string())?;
        if r == 0 {
            break;
        }
        ctx.update(&buf[..r]);
        n += r as u64;
    }
    Ok((crypto::hex(ctx.finish().as_ref()), n))
}

fn read_full(f: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut at = 0;
    while at < buf.len() {
        let r = f.read(&mut buf[at..])?;
        if r == 0 {
            break;
        }
        at += r;
    }
    Ok(at)
}

/// Encrypts `src` (a database dump) into `dst` with the team's current key. `progress(done, total)`; `check` stops it.
pub fn encrypt_file(team: &Team, src: &Path, dst: &Path, created: &str, backup_id: &str, progress: &dyn Fn(u64, u64), check: &dyn Fn() -> Result<(), String>) -> Result<Header, String> {
    let (sha, plain) = sha256_file(src, check)?;
    let header = Header { v: 1, key_id: key_id(&team.team_id, &team.team_key)?, chunk: CHUNK as u32, plain_bytes: plain, sha256: sha, created: created.into(), backup_id: backup_id.into(), epoch: team.key_epoch };
    let hjson = serde_json::to_vec(&header).map_err(|e| e.to_string())?;
    let hhash = crypto::sha256(&hjson);
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &backup_key(&team.team_id, &team.team_key)?).map_err(|_| "bad key")?);
    if let Some(d) = dst.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let mut out = std::io::BufWriter::new(File::create(dst).map_err(|e| e.to_string())?);
    out.write_all(MAGIC).and_then(|_| out.write_all(&(hjson.len() as u32).to_be_bytes())).and_then(|_| out.write_all(&hjson)).map_err(|e| e.to_string())?;
    let mut f = File::open(src).map_err(|e| e.to_string())?;
    let n = chunks_for(plain);
    let mut buf = vec![0u8; CHUNK];
    let mut done = 0u64;
    for i in 0..n {
        check()?;
        let r = read_full(&mut f, &mut buf).map_err(|e| e.to_string())?;
        let mut data = buf[..r].to_vec();
        let iv = crypto::random_bytes(12);
        let nonce = Nonce::try_assume_unique_for_key(&iv).map_err(|_| "bad iv")?;
        key.seal_in_place_append_tag(nonce, Aad::from(aad(&hhash, i, i + 1 == n)), &mut data).map_err(|_| "Encrypting failed")?;
        out.write_all(&(data.len() as u32).to_be_bytes()).and_then(|_| out.write_all(&iv)).and_then(|_| out.write_all(&data)).map_err(|e| e.to_string())?;
        done += r as u64;
        progress(done, plain);
    }
    if done != plain {
        return Err("The backup changed while it was being encrypted.".into());
    }
    out.flush().map_err(|e| e.to_string())?;
    out.into_inner().map_err(|e| e.to_string())?.sync_all().map_err(|e| e.to_string())?;
    Ok(header)
}

/// Reads a copy's header (and checks the format).
pub fn read_header(f: &mut impl Read) -> Result<(Header, Vec<u8>), String> {
    let mut magic = [0u8; 12];
    f.read_exact(&mut magic).map_err(|_| "This isn't a climbOS cloud copy.")?;
    if magic != MAGIC {
        return Err("This isn't a climbOS cloud copy.".into());
    }
    let mut len = [0u8; 4];
    f.read_exact(&mut len).map_err(|_| "This cloud copy is cut short.")?;
    let len = u32::from_be_bytes(len) as usize;
    if len == 0 || len > HEADER_MAX {
        return Err("This cloud copy's header is damaged.".into());
    }
    let mut hjson = vec![0u8; len];
    f.read_exact(&mut hjson).map_err(|_| "This cloud copy is cut short.")?;
    let header: Header = serde_json::from_slice(&hjson).map_err(|_| "This cloud copy's header is damaged.")?;
    if header.v != 1 || header.chunk as usize != CHUNK {
        return Err("This cloud copy was made by a newer climbOS: update climbOS to restore it.".into());
    }
    Ok((header, hjson))
}

/// Decrypts a copy into `dst` with whichever of the team's keys made it, and checks the dump's SHA-256.
pub fn decrypt_file(team: &Team, src: &Path, dst: &Path, progress: &dyn Fn(u64, u64), check: &dyn Fn() -> Result<(), String>) -> Result<Header, String> {
    let mut f = std::io::BufReader::new(File::open(src).map_err(|e| e.to_string())?);
    let (header, hjson) = read_header(&mut f)?;
    let raw = team
        .all_keys()
        .find(|k| key_id(&team.team_id, k).ok().as_deref() == Some(header.key_id.as_str()))
        .ok_or("This copy was made with a team key this Mac doesn't have (it was made before this Mac joined, or by another team).")?;
    let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &backup_key(&team.team_id, raw)?).map_err(|_| "bad key")?);
    let hhash = crypto::sha256(&hjson);
    if let Some(d) = dst.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let tmp = dst.with_extension("partial");
    let mut out = std::io::BufWriter::new(File::create(&tmp).map_err(|e| e.to_string())?);
    let mut sha = ring::digest::Context::new(&ring::digest::SHA256);
    let n = chunks_for(header.plain_bytes);
    let mut done = 0u64;
    let damaged = || "This cloud copy is damaged (a part doesn't match): try another day's copy.".to_string();
    for i in 0..n {
        check()?;
        let mut len = [0u8; 4];
        f.read_exact(&mut len).map_err(|_| damaged())?;
        let len = u32::from_be_bytes(len) as usize;
        if !(16..=CHUNK + 16).contains(&len) {
            return Err(damaged());
        }
        let mut iv = [0u8; 12];
        f.read_exact(&mut iv).map_err(|_| damaged())?;
        let mut data = vec![0u8; len];
        f.read_exact(&mut data).map_err(|_| damaged())?;
        let nonce = Nonce::assume_unique_for_key(iv);
        let plain = key.open_in_place(nonce, Aad::from(aad(&hhash, i, i + 1 == n)), &mut data).map_err(|_| damaged())?;
        sha.update(plain);
        out.write_all(plain).map_err(|e| e.to_string())?;
        done += plain.len() as u64;
        progress(done, header.plain_bytes);
    }
    let mut extra = [0u8; 1];
    if done != header.plain_bytes || f.read(&mut extra).map_err(|e| e.to_string())? != 0 {
        let _ = fs::remove_file(&tmp);
        return Err(damaged());
    }
    if crypto::hex(sha.finish().as_ref()) != header.sha256 {
        let _ = fs::remove_file(&tmp);
        return Err(damaged());
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    fs::rename(&tmp, dst).map_err(|e| e.to_string())?;
    Ok(header)
}

// ---------------------------------------------------------------- which copies to keep

/// `2026-12-07.cbak` → 2026-12-07.
pub fn day_of_name(name: &str) -> Option<chrono::NaiveDate> {
    let d = name.strip_suffix(".cbak")?;
    if d.len() != 10 {
        return None;
    }
    chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()
}

/// The 7 newest days, then the newest copy of each of the 4 weeks before them (ISO weeks no kept daily copy is in).
/// Returns (keep, delete), newest first. Names that aren't a day are never deleted.
pub fn plan_retention(names: &[String]) -> (Vec<String>, Vec<String>) {
    use chrono::Datelike;
    let mut days: Vec<(chrono::NaiveDate, String)> = names.iter().filter_map(|n| day_of_name(n).map(|d| (d, n.clone()))).collect();
    days.sort_by_key(|d| std::cmp::Reverse(d.0));
    days.dedup_by(|a, b| a.0 == b.0);
    let mut keep: Vec<String> = vec![];
    let mut delete: Vec<String> = vec![];
    let mut weeks: Vec<(i32, u32)> = vec![];
    let mut weekly = 0;
    for (i, (d, n)) in days.iter().enumerate() {
        let w = (d.iso_week().year(), d.iso_week().week());
        if i < KEEP_DAILY {
            keep.push(n.clone());
            if !weeks.contains(&w) {
                weeks.push(w);
            }
        } else if weekly < KEEP_WEEKLY && !weeks.contains(&w) {
            keep.push(n.clone());
            weeks.push(w);
            weekly += 1;
        } else {
            delete.push(n.clone());
        }
    }
    (keep, delete)
}

// ---------------------------------------------------------------- the relay

struct Relay {
    http: reqwest::Client,
    base: String,
    team: Team,
}

#[derive(Debug, Clone, Deserialize)]
struct Claim {
    granted: bool,
    #[serde(default)]
    holder: String,
    #[serde(default)]
    done: bool,
}

fn relay_fail(status: u16, body: &[u8]) -> Fail {
    let said = serde_json::from_slice::<Value>(body).ok().and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    match status {
        410 => Fail::Permanent("The team's key changed (someone was removed from the team). climbOS picks up the new key at its next sync: try again in a minute.".into()),
        503 => Fail::Permanent("The team's relay doesn't have cloud copies switched on yet (its storage isn't connected).".into()),
        404 if said.is_empty() || said == "Not found" => Fail::Permanent("The team's relay is older than cloud copies: it needs an update.".into()),
        403 => Fail::Permanent("The team's relay refused this Mac's team key.".into()),
        _ if said.is_empty() => Fail::Other(format!("The team's relay answered {status}.")),
        _ => Fail::Other(format!("The team's relay answered {status}: {said}.")),
    }
}

fn net_fail(e: reqwest::Error) -> Fail {
    if e.is_timeout() {
        Fail::Other("The team's relay didn't answer in time.".into())
    } else {
        Fail::Other("Couldn't reach the team's relay (is the Mac online?).".into())
    }
}

impl Relay {
    fn of(deps: &CloudDeps) -> Result<Relay, Fail> {
        let team = (deps.team)().ok_or_else(|| Fail::Permanent("This Mac isn't in a team, so there's nowhere to keep cloud copies.".into()))?;
        let base = (deps.relay_url)().trim_end_matches('/').to_string();
        if base.is_empty() {
            return Err(Fail::Permanent("The team has no relay set up.".into()));
        }
        Ok(Relay { http: crate::sync::cloud::http_client(), base, team })
    }

    fn url(&self, path: &str) -> String {
        format!("{}/v1/teams/{}/{path}", self.base, crypto::team_tag(&self.team.team_id))
    }

    fn token(&self) -> Result<String, Fail> {
        crypto::relay_token(&self.team.team_id, &self.team.team_key).map_err(Fail::Other)
    }

    async fn send(&self, path: &str, ctype: &str, body: Vec<u8>, timeout: Duration) -> Result<reqwest::Response, Fail> {
        let res = self
            .http
            .post(self.url(path))
            .header("authorization", format!("Bearer {}", self.token()?))
            .header("content-type", ctype)
            .body(body)
            .timeout(timeout)
            .send()
            .await
            .map_err(net_fail)?;
        if !res.status().is_success() {
            let status = res.status().as_u16();
            let body = res.bytes().await.map(|b| b.to_vec()).unwrap_or_default();
            return Err(relay_fail(status, &body));
        }
        Ok(res)
    }

    async fn json(&self, path: &str, body: Value) -> Result<Value, Fail> {
        let res = self.send(path, "application/json", body.to_string().into_bytes(), Duration::from_secs(30)).await?;
        let bytes = res.bytes().await.map_err(net_fail)?;
        serde_json::from_slice(&bytes).map_err(|_| Fail::Other("The team's relay sent something unexpected.".into()))
    }

    async fn claim(&self, day: &str) -> Result<Claim, Fail> {
        let v = self.json("backup_claim", json!({ "device": self.team.device_id, "day": day })).await?;
        serde_json::from_value(v).map_err(|_| Fail::Other("The team's relay sent something unexpected.".into()))
    }

    async fn done(&self, day: &str) -> Result<(), Fail> {
        self.json("backup_done", json!({ "device": self.team.device_id, "day": day })).await.map(|_| ())
    }

    async fn list(&self) -> Result<Vec<Value>, Fail> {
        let v = self.json("backups/list", json!({})).await?;
        Ok(v.get("copies").and_then(Value::as_array).cloned().unwrap_or_default())
    }
}

// ---------------------------------------------------------------- this Mac's record

fn state_file(data_dir: &Path) -> PathBuf {
    mac_backup_root(data_dir).join("cloud-state.json")
}

fn upload_dir(data_dir: &Path) -> PathBuf {
    mac_backup_root(data_dir).join(".cloud-upload")
}

/// Where fetched copies are decrypted (one at a time).
pub fn copies_root(data_dir: &Path) -> PathBuf {
    mac_backup_root(data_dir).join("cloud-copies")
}

pub fn read_state(data_dir: &Path) -> Value {
    read_json(&state_file(data_dir)).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

fn update_state(data_dir: &Path, f: impl FnOnce(&mut serde_json::Map<String, Value>)) {
    let mut s = read_state(data_dir);
    if let Some(o) = s.as_object_mut() {
        f(o);
    }
    if let Some(d) = state_file(data_dir).parent() {
        let _ = fs::create_dir_all(d);
    }
    let _ = write_json_atomic(&state_file(data_dir), &s);
}

/// Today's local date, as the copies are named.
pub fn local_day(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms).map(|d| d.with_timezone(&chrono::Local).format("%Y-%m-%d").to_string()).unwrap_or_default()
}

/// Whether housekeeping should queue an upload now: in a team, after 3 am, and no copy (this Mac's or another's) in
/// 20 hours.
pub fn upload_due(env: &DataEnv, now: i64) -> bool {
    let Some(deps) = &env.cloud else { return false };
    if (deps.team)().is_none() || super::util::local_hour(now) < AFTER_HOUR {
        return false;
    }
    let s = read_state(&env.data_dir);
    let last_ok = s["last_ok_ms"].as_i64().unwrap_or(0);
    let tried = s["last_attempt_ms"].as_i64().unwrap_or(0);
    // A failed or waiting try is retried at the next hourly housekeeping.
    now - last_ok >= EVERY_MS && now - tried >= 50 * 60_000
}

/// The newest local backup with a database dump: (id, created, dump file, size).
fn newest_dump(env: &DataEnv) -> Option<(String, String, PathBuf, u64)> {
    list_backups(&env.data_dir, &env.dir.root()).into_iter().find_map(|b| {
        let id = b["id"].as_str()?.to_string();
        let root = backup_root(&b);
        let entry = read_snapshot_files(&root, &id)?.pg_dump?;
        let file = root.join(&id).join("db").join(DUMP_FILE);
        file.is_file().then(|| (id, b["created_at"].as_str().unwrap_or("").to_string(), file, entry.size))
    })
}

fn mb(n: u64) -> String {
    format!("{:.1} MB", n as f64 / 1_048_576.0)
}

// ---------------------------------------------------------------- the upload job

pub fn upload_task(env: Arc<DataEnv>) -> TaskFn {
    let pg = env.pg.clone();
    let every = env.every_ms;
    make_data_task(
        pg,
        every,
        KIND,
        Arc::new(move |ctx: Arc<Ctx>| {
            let env = env.clone();
            Box::pin(async move {
                let r = upload(&env, &ctx).await;
                update_state(&env.data_dir, |s| {
                    s.insert("last_attempt_ms".into(), json!(now_ms()));
                    match &r {
                        Ok(_) => {
                            s.remove("last_error");
                        }
                        Err(f) => {
                            s.insert("last_error".into(), json!(f.message()));
                        }
                    }
                });
                r
            })
        }),
        None,
    )
}

async fn upload(env: &Arc<DataEnv>, ctx: &Arc<Ctx>) -> Result<String, Fail> {
    let deps = env.cloud.clone().ok_or_else(|| Fail::Permanent("Cloud copies need team sync, which isn't running.".into()))?;
    let manual = ctx.job.payload_true("manual");
    ctx.stage("Checking", "Checking the power and the team's relay", 2.0);
    if !manual {
        if let Some(why) = (deps.power_wait)() {
            update_state(&env.data_dir, |s| {
                s.insert("last_skip".into(), json!(why));
            });
            ctx.set_result("waiting", json!(why));
            return Ok(format!("Cloud copy waits: {why}"));
        }
    }
    let relay = Relay::of(&deps)?;
    let day = local_day(now_ms());
    let name = format!("{day}.cbak");

    // Only one Mac a day.
    let claim = relay.claim(&day).await?;
    if !claim.granted {
        let why = if claim.done { "Today's cloud copy is already up (another of the team's Macs made it)." } else { "Another of the team's Macs is making today's cloud copy." };
        let why = if claim.done && claim.holder == relay.team.device_id { "Today's cloud copy is already up." } else { why };
        if claim.done {
            update_state(&env.data_dir, |s| {
                s.insert("last_ok_ms".into(), json!(now_ms()));
                s.insert("last_ok_day".into(), json!(day));
                s.insert("last_skip".into(), json!(why));
            });
        }
        ctx.set_result("skipped", json!(why));
        return Ok(why.to_string());
    }

    // The newest backup's dump, encrypted (or the one an earlier try left, to carry on its upload).
    let tmp = upload_dir(&env.data_dir).join(&name);
    let resumed = ctx.cp_str("upload_id").filter(|_| tmp.is_file() && ctx.cp_str("name").as_deref() == Some(name.as_str()));
    let header = match &resumed {
        Some(_) => {
            let mut f = File::open(&tmp)?;
            read_header(&mut f).map_err(Fail::Other)?.0
        }
        None => {
            let (bid, created, dump, size) = newest_dump(env).ok_or_else(|| Fail::Permanent("There's no backup with a copy of the database on this Mac yet: the nightly backup makes one.".into()))?;
            rm_rf(&upload_dir(&env.data_dir));
            let free = (env.free)(&env.data_dir);
            if free < (size as f64) * 1.1 + 512.0 * 1_048_576.0 {
                return Err(Fail::Permanent(format!("Not enough free space to encrypt the backup ({} needed).", mb(size + size / 10))));
            }
            ctx.stage("Encrypting", &format!("Encrypting the backup from {} on this Mac ({})", created.get(..16).unwrap_or(&created).replace('T', " "), mb(size)), 5.0);
            let team = relay.team.clone();
            let c2 = ctx.clone();
            let c3 = ctx.clone();
            let t2 = tmp.clone();
            let h = tokio::task::spawn_blocking(move || {
                encrypt_file(
                    &team,
                    &dump,
                    &t2,
                    &created,
                    &bid,
                    &|done, total| c2.stage("Encrypting", &format!("Encrypting the backup on this Mac: {} of {}", mb(done), mb(total)), 5.0 + 35.0 * done as f64 / total.max(1) as f64),
                    &|| c3.check().map_err(|f| f.message().to_string()),
                )
            })
            .await
            .map_err(|e| Fail::Other(e.to_string()))?;
            let h = match h {
                Ok(h) => h,
                Err(e) => {
                    rm_rf(&upload_dir(&env.data_dir));
                    ctx.check()?;
                    return Err(Fail::Other(e));
                }
            };
            ctx.save().await;
            h
        }
    };

    // The upload, in parts.
    let total = fs::metadata(&tmp)?.len();
    let upload_id = match resumed {
        Some(id) => id,
        None => {
            let meta = json!({ "created": header.created, "device": relay.team.device_id, "keyId": header.key_id, "plainBytes": header.plain_bytes, "sha256": header.sha256, "epoch": header.epoch });
            let v = relay.json("backups/start", json!({ "name": name, "meta": meta })).await?;
            let id = v["uploadId"].as_str().ok_or_else(|| Fail::Other("The team's relay didn't start the upload.".into()))?.to_string();
            ctx.set_cp("name", json!(name));
            ctx.set_cp("upload_id", json!(id));
            ctx.set_cp("parts", json!([]));
            ctx.save().await;
            id
        }
    };
    let mut parts: Vec<Value> = ctx.cp("parts").and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let count = total.div_ceil(PART).max(1);
    let r = async {
        let mut f = File::open(&tmp)?;
        for n in (parts.len() as u64 + 1)..=count {
            ctx.check()?;
            let at = (n - 1) * PART;
            ctx.stage("Uploading", &format!("Uploading the encrypted copy: {} of {}", mb(at), mb(total)), 40.0 + 50.0 * at as f64 / total.max(1) as f64);
            f.seek(SeekFrom::Start(at))?;
            let mut buf = vec![0u8; PART.min(total - at) as usize];
            f.read_exact(&mut buf)?;
            let q = format!("backups/part?name={name}&upload={}&n={n}", urlencode(&upload_id));
            let res = relay.send(&q, "application/octet-stream", buf, Duration::from_secs(600)).await?;
            let v: Value = serde_json::from_slice(&res.bytes().await.map_err(net_fail)?).map_err(|_| Fail::Other("The team's relay sent something unexpected.".into()))?;
            parts.push(json!({ "partNumber": n, "etag": v["etag"] }));
            ctx.set_cp("parts", json!(parts));
            ctx.save().await;
        }
        ctx.stage("Uploading", "Finishing the upload", 91.0);
        relay.json("backups/complete", json!({ "name": name, "uploadId": upload_id, "parts": parts })).await?;
        Ok::<_, Fail>(())
    }
    .await;
    if let Err(e) = r {
        // A stop or a closing climbOS carries on next time; anything else starts over.
        if !matches!(e, Fail::Stopped(_) | Fail::Paused(_)) {
            let _ = relay.json("backups/abort", json!({ "name": name, "uploadId": upload_id })).await;
            ctx.set_cp("upload_id", Value::Null);
            rm_rf(&upload_dir(&env.data_dir));
        }
        return Err(e);
    }
    relay.done(&day).await?;
    rm_rf(&upload_dir(&env.data_dir));
    ctx.set_cp("upload_id", Value::Null);

    // 7 daily + 4 weekly.
    ctx.stage("Tidying", "Deleting cloud copies older than 7 days and 4 weeks", 95.0);
    let names: Vec<String> = relay.list().await?.iter().filter_map(|c| c["name"].as_str().map(str::to_string)).collect();
    let (keep, delete) = plan_retention(&names);
    if !delete.is_empty() {
        relay.json("backups/delete", json!({ "names": delete })).await?;
    }
    update_state(&env.data_dir, |s| {
        s.insert("last_ok_ms".into(), json!(now_ms()));
        s.insert("last_ok_day".into(), json!(day));
        s.insert("last_name".into(), json!(name));
        s.insert("last_bytes".into(), json!(total));
        s.insert("last_backup_created".into(), json!(header.created));
        s.remove("last_skip");
    });
    let _ = audit(&env.pg, ctx.job.requested_by.as_deref(), "admin.data_cloud_backup", "data_backup", Some(&header.backup_id), json!({ "name": name, "bytes": total, "kept": keep.len(), "deleted": delete })).await;
    ctx.set_result("name", json!(name));
    ctx.set_result("bytes", json!(total));
    ctx.set_result("kept", json!(keep));
    ctx.set_result("deleted", json!(delete));
    Ok(format!("Cloud copy {day} uploaded ({}); {} kept, {} older deleted", mb(total), keep.len(), delete.len()))
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

// ---------------------------------------------------------------- fetching a copy for a restore

fn set_fetch(env: &DataEnv, v: Value) {
    *env.cloud_fetch.lock().unwrap_or_else(|e| e.into_inner()) = v;
}

fn fetch_status(env: &DataEnv) -> Value {
    env.cloud_fetch.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// A fetched copy's folder name: its day.
pub fn cloud_id_ok(id: &str) -> bool {
    id.len() == 10 && chrono::NaiveDate::parse_from_str(id, "%Y-%m-%d").is_ok()
}

/// A fetched, decrypted copy ready for the rollback: (dump file, cloud.json).
pub fn fetched(data_dir: &Path, id: &str) -> Option<(PathBuf, Value)> {
    if !cloud_id_ok(id) {
        return None;
    }
    let dir = copies_root(data_dir).join(id);
    let meta = read_json(&dir.join("cloud.json"))?;
    let file = dir.join(DUMP_FILE);
    file.is_file().then_some((file, meta))
}

async fn fetch(env: Arc<DataEnv>, name: String, size: u64) -> Result<Value, Fail> {
    let deps = env.cloud.clone().ok_or_else(|| Fail::Permanent("Cloud copies need team sync, which isn't running.".into()))?;
    let relay = Relay::of(&deps)?;
    let day = name.trim_end_matches(".cbak").to_string();
    let root = copies_root(&env.data_dir);
    // One fetched copy at a time.
    rm_rf(&root);
    let dir = root.join(&day);
    fs::create_dir_all(&dir)?;
    let enc = dir.join("download.cbak");
    let progress = |stage: &str, detail: String, percent: f64| set_fetch(&env, json!({ "state": "running", "name": name, "stage": stage, "detail": detail, "percent": (percent * 10.0).round() / 10.0 }));
    progress("Downloading", format!("Downloading the {day} cloud copy ({})", mb(size)), 1.0);
    let mut res = relay.send(&format!("backups/get?name={name}"), "application/json", b"{}".to_vec(), Duration::from_secs(3600)).await?;
    let total = res.content_length().unwrap_or(size).max(1);
    let mut out = std::io::BufWriter::new(File::create(&enc)?);
    let mut got = 0u64;
    let mut last = 0u64;
    while let Some(chunk) = res.chunk().await.map_err(net_fail)? {
        out.write_all(&chunk)?;
        got += chunk.len() as u64;
        if got - last >= 1_048_576 {
            last = got;
            progress("Downloading", format!("Downloading the {day} cloud copy: {} of {}", mb(got), mb(total)), 1.0 + 59.0 * got as f64 / total as f64);
        }
    }
    out.flush()?;
    drop(out);
    progress("Decrypting", "Decrypting the copy on this Mac".into(), 60.0);
    let team = relay.team.clone();
    let e2 = env.clone();
    let n2 = name.clone();
    let enc2 = enc.clone();
    let dump = dir.join(DUMP_FILE);
    let header = tokio::task::spawn_blocking(move || {
        decrypt_file(
            &team,
            &enc2,
            &dump,
            &|done, total| set_fetch(&e2, json!({ "state": "running", "name": n2, "stage": "Decrypting", "detail": format!("Decrypting the copy on this Mac: {} of {}", mb(done), mb(total)), "percent": ((60.0 + 39.0 * done as f64 / total.max(1) as f64) * 10.0).round() / 10.0 })),
            &|| Ok(()),
        )
    })
    .await
    .map_err(|e| Fail::Other(e.to_string()))?
    .map_err(Fail::Permanent)?;
    let _ = fs::remove_file(&enc);
    let meta = json!({ "id": day, "name": name, "created_at": header.created, "sha256": header.sha256, "bytes": header.plain_bytes, "backup_id": header.backup_id, "epoch": header.epoch, "fetched_at": now_iso() });
    write_json_atomic(&dir.join("cloud.json"), &meta)?;
    Ok(meta)
}

// ---------------------------------------------------------------- the calls

/// climbos_data_cloud_status and _list (Owners and Admins), _upload_now (Owners and Admins), _fetch (the Owner).
pub async fn call(env: &Arc<DataEnv>, name: &str, args: Value, caller: &Caller) -> Result<Value, Fail> {
    let a = args.as_object().cloned().unwrap_or_default();
    let on = env.cloud.as_ref().map(|d| (d.team)().is_some()).unwrap_or(false);
    match name {
        "climbos_data_cloud_status" => {
            require_data_manager(&env.pg, caller, false).await?;
            Ok(json!({ "available": on, "state": read_state(&env.data_dir), "fetch": fetch_status(env), "policy": { "daily": KEEP_DAILY, "weekly": KEEP_WEEKLY, "min_battery": MIN_BATTERY } }))
        }
        "climbos_data_cloud_list" => {
            require_data_manager(&env.pg, caller, false).await?;
            let deps = env.cloud.clone().filter(|_| on).ok_or_else(|| Fail::bad("Cloud copies need this Mac to be in a team."))?;
            let copies = Relay::of(&deps)?.list().await?;
            Ok(json!({ "copies": copies, "state": read_state(&env.data_dir), "fetch": fetch_status(env) }))
        }
        "climbos_data_cloud_upload_now" => {
            let (me, _) = require_data_manager(&env.pg, caller, false).await?;
            if !on {
                return Err(Fail::bad("Cloud copies need this Mac to be in a team."));
            }
            let (id, queued) = super::jobs::queue_data_job(
                &env.pg,
                QueueOpts { kind: KIND, user_id: Some(&me), dataset_id: None, payload: json!({ "manual": true }), detail: "Uploading today's cloud copy".into(), audit: Some(super::jobs::AuditOpts::new("admin.data_cloud_backup_requested", "data_backup")) },
            )
            .await?;
            Ok(json!({ "job_id": id, "queued": queued }))
        }
        "climbos_data_cloud_fetch" => {
            let (me, _) = require_data_manager(&env.pg, caller, true).await?;
            let deps = env.cloud.clone().filter(|_| on).ok_or_else(|| Fail::bad("Cloud copies need this Mac to be in a team."))?;
            let copy = a.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("").to_string();
            if day_of_name(&copy).is_none() {
                return Err(Fail::bad("Choose a cloud copy."));
            }
            if fetch_status(env)["state"] == "running" {
                return Err(Fail::bad("A cloud copy is already being downloaded."));
            }
            let listed = Relay::of(&deps)?.list().await?;
            let size = listed.iter().find(|c| c["name"] == copy.as_str()).and_then(|c| c["size"].as_u64()).ok_or_else(|| Fail::not_found("That cloud copy isn't there any more."))?;
            let free = (env.free)(&env.data_dir);
            if free < (size as f64) * 2.2 + 512.0 * 1_048_576.0 {
                return Err(Fail::bad(format!("Not enough free space on this Mac to download and decrypt this copy ({} needed).", mb(size * 2 + size / 5))));
            }
            set_fetch(env, json!({ "state": "running", "name": copy, "stage": "Starting", "detail": "Starting the download", "percent": 0 }));
            let e = env.clone();
            tauri::async_runtime::spawn(async move {
                let r = fetch(e.clone(), copy.clone(), size).await;
                match r {
                    Ok(meta) => {
                        let _ = audit(&e.pg, Some(&me), "admin.data_cloud_backup_fetched", "data_backup", meta["backup_id"].as_str(), json!({ "name": copy })).await;
                        set_fetch(&e, json!({ "state": "ready", "name": copy, "stage": "Ready", "detail": "Downloaded and decrypted: ready to put back", "percent": 100, "cloud_id": meta["id"], "copy": meta }));
                    }
                    Err(f) => {
                        rm_rf(&copies_root(&e.data_dir));
                        set_fetch(&e, json!({ "state": "failed", "name": copy, "stage": "Failed", "detail": f.message(), "percent": 0, "error": f.message() }));
                    }
                }
            });
            Ok(json!({ "started": true, "fetch": fetch_status(env) }))
        }
        _ => Err(Fail::not_found("No such call.")),
    }
}

