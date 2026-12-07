//! A new team key when someone is removed (docs/gaps-2026-12.md G43; owner's answer 2026-12-07: "rotate the team key
//! and relay token, and wipe the team's data on the removed Mac at its next check-in").
//!
//! Every Mac has its own key pair (`<data>/device-keys.json`, never synced, never leaves the Mac): an X25519 key that
//! new team keys are sealed to, and an Ed25519 key that signs a change of key. The public halves go in the synced
//! table `climbos_team.device_keys` with the email of the person signed in on that Mac, so the team knows whose Mac is
//! whose.
//!
//! When an Owner or Admin removes someone, their Mac:
//! 1. makes a new team key and seals it (with the earlier keys, so old changes stay readable) to every Mac in
//!    `device_keys` that isn't the removed person's;
//! 2. writes one signed record, a [`Rotation`]: the new key's number, the sealed copies, the removed person's Macs and
//!    email, who did it;
//! 3. asks the relay to swap the team's token for the new key's (`rotate`), handing it the record. From then on the
//!    relay answers the old token with the record (410) and nothing else;
//! 4. takes the new key itself and keeps the record, to hand to Macs that ask over the local network with the old key.
//!
//! A Mac that receives the record ([`judge`]): checks it's for its team and newer than its key, that the signature is
//! good and that the signer is an Owner's or Admin's Mac it knows (the runtime checks the last part against its own
//! data). Then: if a sealed copy is for this Mac, it opens it and carries on with the new key; if this Mac or its
//! person is in the removed list, it erases the team's data (sync/wipe.rs). A record that fails any check changes
//! nothing; a network error is never a reason to erase anything.

use std::collections::BTreeMap;
use std::path::Path;

use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use x25519_dalek::{PublicKey, StaticSecret};

use super::crypto::{self, SealKey, Team};
use super::store::{self, p};
use crate::db::DbError;

/// device-keys.json.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeyFile {
    box_secret: String,
    sign_pkcs8: String,
}

/// This Mac's own key pair.
pub struct DeviceKeys {
    box_secret: StaticSecret,
    sign: Ed25519KeyPair,
}

pub const KEY_FILE: &str = "device-keys.json";

fn secret32() -> [u8; 32] {
    crypto::random_bytes(32).try_into().expect("32 bytes")
}

impl DeviceKeys {
    pub fn generate() -> DeviceKeys {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).expect("an Ed25519 key");
        DeviceKeys { box_secret: StaticSecret::from(secret32()), sign: Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).expect("a fresh key") }
    }

    fn from_file(f: &KeyFile) -> Result<DeviceKeys, String> {
        let b: [u8; 32] = crypto::from_base64(&f.box_secret)?.try_into().map_err(|_| "device-keys.json: not a 32-byte key".to_string())?;
        let sign = Ed25519KeyPair::from_pkcs8(&crypto::from_base64(&f.sign_pkcs8)?).map_err(|_| "device-keys.json: not an Ed25519 key".to_string())?;
        Ok(DeviceKeys { box_secret: StaticSecret::from(b), sign })
    }

    /// This Mac's keys, made and saved (readable by this user only) the first time.
    pub fn load_or_create(data_dir: &Path) -> Result<DeviceKeys, String> {
        let path = data_dir.join(KEY_FILE);
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(f) = serde_json::from_str::<KeyFile>(&text) {
                return DeviceKeys::from_file(&f);
            }
        }
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).map_err(|_| "Couldn't make this Mac's signing key.".to_string())?;
        let f = KeyFile { box_secret: crypto::to_base64(&secret32()), sign_pkcs8: crypto::to_base64(pkcs8.as_ref()) };
        let keys = DeviceKeys::from_file(&f)?;
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string(&f).unwrap_or_default()).map_err(|e| format!("Couldn't save this Mac's keys: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&tmp, &path).map_err(|e| format!("Couldn't save this Mac's keys: {e}"))?;
        Ok(keys)
    }

    pub fn box_public(&self) -> String {
        crypto::to_base64(PublicKey::from(&self.box_secret).as_bytes())
    }

    pub fn sign_public(&self) -> String {
        crypto::to_base64(self.sign.public_key().as_ref())
    }

    pub fn sign(&self, msg: &[u8]) -> String {
        crypto::to_base64(self.sign.sign(msg).as_ref())
    }

    /// Opens what [`seal_to`] sealed to this Mac for `context`.
    pub fn open_sealed(&self, sealed: &str, context: &str) -> Result<Vec<u8>, String> {
        let buf = crypto::from_base64(sealed)?;
        if buf.len() < 32 + 28 {
            return Err("Not a sealed key.".into());
        }
        let eph: [u8; 32] = buf[..32].try_into().expect("32 bytes");
        let key = box_key(self.box_secret.diffie_hellman(&PublicKey::from(eph)).as_bytes(), &eph, PublicKey::from(&self.box_secret).as_bytes(), context);
        crypto::open_json(&key, &crypto::to_base64(&buf[32..])).map(String::into_bytes)
    }
}

fn box_key(shared: &[u8; 32], eph: &[u8; 32], recipient: &[u8; 32], context: &str) -> SealKey {
    SealKey::from_raw(crypto::hkdf32(shared, &format!("{}{}", crypto::hex(eph), crypto::hex(recipient)), &format!("climbos-rekey-v1:{context}")))
}

/// Seals `plain` (UTF-8 text) so only the Mac with `recipient_box_public`'s secret can open it, for `context` (the
/// team, the key's number and the Mac: a copy can't be replayed to another Mac or another change of key).
pub fn seal_to(recipient_box_public: &str, plain: &str, context: &str) -> Result<String, String> {
    let rb: [u8; 32] = crypto::from_base64(recipient_box_public)?.try_into().map_err(|_| "Not a Mac's public key.".to_string())?;
    let eph = StaticSecret::from(secret32());
    let eph_pub = *PublicKey::from(&eph).as_bytes();
    let key = box_key(eph.diffie_hellman(&PublicKey::from(rb)).as_bytes(), &eph_pub, &rb, context);
    let sealed = crypto::from_base64(&crypto::seal_json(&key, plain))?;
    let mut out = eph_pub.to_vec();
    out.extend_from_slice(&sealed);
    Ok(crypto::to_base64(&out))
}

pub fn verify(sign_public: &str, msg: &[u8], sig: &str) -> bool {
    let (Ok(k), Ok(s)) = (crypto::from_base64(sign_public), crypto::from_base64(sig)) else { return false };
    UnparsedPublicKey::new(&ED25519, k).verify(msg, &s).is_ok()
}

// ---------------------------------------------------------------- the record

/// One change of the team key, signed by the Mac that made it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rotation {
    pub v: u32,
    pub team_id: String,
    /// The new key's number.
    pub epoch: u32,
    pub at: u64,
    pub by_device: String,
    pub by_email: String,
    pub by_sign_public: String,
    /// Mac → the new key (and the earlier ones), sealed to that Mac.
    pub rekeys: BTreeMap<String, String>,
    pub removed_devices: Vec<String>,
    pub removed_emails: Vec<String>,
    #[serde(default)]
    pub sig: String,
}

/// What each sealed copy holds.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Keys {
    team_key: String,
    previous_keys: Vec<String>,
}

fn context(team_id: &str, epoch: u32, device: &str) -> String {
    format!("{team_id}:{epoch}:{device}")
}

impl Rotation {
    fn signed_bytes(&self) -> Vec<u8> {
        let mut c = self.clone();
        c.sig = String::new();
        serde_json::to_vec(&c).unwrap_or_default()
    }

    pub fn signature_ok(&self) -> bool {
        !self.sig.is_empty() && verify(&self.by_sign_public, &self.signed_bytes(), &self.sig)
    }

    pub fn to_text(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }

    pub fn parse(text: &str) -> Option<Rotation> {
        serde_json::from_str(text).ok().filter(|r: &Rotation| r.v == 1)
    }
}

/// A Mac's public keys as `climbos_team.device_keys` has them.
#[derive(Debug, Clone, PartialEq)]
pub struct DeviceKeyRow {
    pub device_id: String,
    pub email: String,
    pub box_public: String,
    pub sign_public: String,
}

/// A change of key ready to send to the relay.
#[derive(Debug, Clone)]
pub struct Plan {
    pub team: Team,
    pub rotation: Rotation,
    /// SHA-256 (hex) of the new key's relay token: what the relay keeps.
    pub new_token_hash: String,
}

pub fn token_hash(team_id: &str, team_key: &str) -> Result<String, String> {
    Ok(crypto::hex(&crypto::sha256(crypto::relay_token(team_id, team_key)?.as_bytes())))
}

/// The new key after `removed_email` left: sealed to every known Mac except theirs (this one always included).
pub fn plan(team: &Team, me: &DeviceKeys, my_email: &str, rows: &[DeviceKeyRow], removed_email: &str, now: u64) -> Result<Plan, String> {
    let removed_email = removed_email.trim().to_lowercase();
    if removed_email.is_empty() {
        return Err("No one to remove.".into());
    }
    if my_email.trim().eq_ignore_ascii_case(&removed_email) {
        return Err("You can't remove yourself this way.".into());
    }
    let new_key = crypto::to_base64(&crypto::random_bytes(32));
    let mut previous = vec![team.team_key.clone()];
    previous.extend(team.previous_keys.iter().cloned());
    let epoch = team.key_epoch + 1;
    let payload = serde_json::to_string(&Keys { team_key: new_key.clone(), previous_keys: previous.clone() }).map_err(|e| e.to_string())?;
    let mut rekeys = BTreeMap::new();
    let mut removed_devices = Vec::new();
    rekeys.insert(team.device_id.clone(), seal_to(&me.box_public(), &payload, &context(&team.team_id, epoch, &team.device_id))?);
    for r in rows {
        if r.device_id == team.device_id {
            continue;
        }
        if r.email.trim().eq_ignore_ascii_case(&removed_email) {
            removed_devices.push(r.device_id.clone());
            continue;
        }
        match seal_to(&r.box_public, &payload, &context(&team.team_id, epoch, &r.device_id)) {
            Ok(s) => {
                rekeys.insert(r.device_id.clone(), s);
            }
            Err(e) => eprintln!("[sync] Mac {} has no usable key ({e}); it gets the new team key at its next sign-in", r.device_id),
        }
    }
    removed_devices.sort();
    let mut rotation = Rotation {
        v: 1,
        team_id: team.team_id.clone(),
        epoch,
        at: now,
        by_device: team.device_id.clone(),
        by_email: my_email.trim().to_lowercase(),
        by_sign_public: me.sign_public(),
        rekeys,
        removed_devices,
        removed_emails: vec![removed_email],
        sig: String::new(),
    };
    rotation.sig = me.sign(&rotation.signed_bytes());
    let new_team = Team { team_key: new_key.clone(), key_epoch: epoch, previous_keys: previous, ..team.clone() };
    Ok(Plan { new_token_hash: token_hash(&team.team_id, &new_key)?, team: new_team, rotation })
}

/// What a received record means for this Mac.
#[derive(Debug, Clone, PartialEq)]
pub enum Verdict {
    /// Carry on with this team (the new key).
    Rekeyed(Team),
    /// This Mac or its person was removed: erase the team's data.
    Removed,
    /// A real change of key, but no copy for this Mac (it hadn't published its keys): sign in again to get it.
    NoCopy,
    /// Nothing to do, and why (another team, already have it, a bad signature, a signer we don't trust).
    Ignore(&'static str),
}

/// Decides what `r` means. `signer_trusted`: the runtime found `r.by_sign_public` on `r.by_device`'s row in this
/// Mac's `device_keys`, and that Mac's person is an Owner or Admin here.
pub fn judge(team: &Team, my_email: Option<&str>, keys: &DeviceKeys, r: &Rotation, signer_trusted: bool) -> Verdict {
    if r.team_id != team.team_id {
        return Verdict::Ignore("another team");
    }
    if r.epoch <= team.key_epoch {
        return Verdict::Ignore("already has this key");
    }
    if !r.signature_ok() {
        return Verdict::Ignore("bad signature");
    }
    if !signer_trusted {
        return Verdict::Ignore("signer not an Owner's or Admin's Mac known here");
    }
    if let Some(sealed) = r.rekeys.get(&team.device_id) {
        let Ok(plain) = keys.open_sealed(sealed, &context(&team.team_id, r.epoch, &team.device_id)) else { return Verdict::Ignore("sealed copy doesn't open") };
        let Ok(k) = serde_json::from_slice::<Keys>(&plain) else { return Verdict::Ignore("sealed copy unreadable") };
        if crypto::from_base64(&k.team_key).map(|b| b.len()) != Ok(32) {
            return Verdict::Ignore("sealed copy unreadable");
        }
        return Verdict::Rekeyed(Team { team_key: k.team_key, previous_keys: k.previous_keys, key_epoch: r.epoch, ..team.clone() });
    }
    let mine = r.removed_devices.contains(&team.device_id) || my_email.is_some_and(|e| r.removed_emails.iter().any(|x| x.eq_ignore_ascii_case(e.trim())));
    if mine {
        Verdict::Removed
    } else {
        Verdict::NoCopy
    }
}

// ---------------------------------------------------------------- what this Mac keeps

/// `<data>/rotations.json`: the records this Mac has seen, by the new key's number, so it can answer a teammate that
/// still uses an older key over the local network.
pub const ROTATIONS_FILE: &str = "rotations.json";
/// `<data>/rotation-pending.json`: a removal whose change of key couldn't reach the relay yet (retried every round).
pub const PENDING_FILE: &str = "rotation-pending.json";

pub fn remember(data_dir: &Path, r: &Rotation) {
    let path = data_dir.join(ROTATIONS_FILE);
    let mut all: BTreeMap<String, String> = std::fs::read_to_string(&path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    all.insert(r.epoch.to_string(), r.to_text());
    let _ = std::fs::write(&path, serde_json::to_string(&all).unwrap_or_default());
}

/// The record that retired the key at index `i` of [`Team::all_keys`] (0 is the current key: none).
pub fn record_for_key(data_dir: &Path, team: &Team, i: usize) -> Option<String> {
    if i == 0 || i as u32 > team.key_epoch {
        return None;
    }
    let all: BTreeMap<String, String> = std::fs::read_to_string(data_dir.join(ROTATIONS_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok())?;
    all.get(&(team.key_epoch + 1 - i as u32).to_string()).cloned()
}

pub fn pending(data_dir: &Path) -> Option<String> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(data_dir.join(PENDING_FILE)).ok()?).ok()?;
    v.get("email").and_then(Value::as_str).map(str::to_string)
}

pub fn set_pending(data_dir: &Path, email: Option<&str>) {
    let path = data_dir.join(PENDING_FILE);
    match email {
        Some(e) => {
            let _ = std::fs::write(path, json!({ "email": e }).to_string());
        }
        None => {
            let _ = std::fs::remove_file(path);
        }
    }
}

// ---------------------------------------------------------------- the synced table

/// Creates `climbos_team.device_keys` (before sync's install, so it gets its capture trigger). Macs before 1.5.11
/// don't have it and skip its changes.
pub async fn install(c: &tokio_postgres::Client) -> Result<(), String> {
    c.batch_execute(
        "create schema if not exists climbos_team;
         create table if not exists climbos_team.device_keys (
           device_id text primary key,
           email text not null,
           box_public text not null,
           sign_public text not null,
           updated_at timestamptz not null default now()
         );",
    )
    .await
    .map_err(|e| e.to_string())
}

/// Puts this Mac's public keys and its person's email in the team's table (only when something changed).
pub async fn publish(c: &tokio_postgres::Client, device_id: &str, email: &str, keys: &DeviceKeys) -> Result<bool, DbError> {
    let (bp, sp, email) = (keys.box_public(), keys.sign_public(), email.trim().to_lowercase());
    let have = store::query_one(c, "select email, box_public, sign_public from climbos_team.device_keys where device_id = $1", &[p(device_id)]).await?;
    if have.as_ref().is_some_and(|r| store::text(r, "email").as_deref() == Some(email.as_str()) && store::text(r, "box_public").as_deref() == Some(bp.as_str()) && store::text(r, "sign_public").as_deref() == Some(sp.as_str())) {
        return Ok(false);
    }
    store::execute(
        c,
        "insert into climbos_team.device_keys (device_id, email, box_public, sign_public, updated_at) values ($1, $2, $3, $4, now())
         on conflict (device_id) do update set email = excluded.email, box_public = excluded.box_public, sign_public = excluded.sign_public, updated_at = now()",
        &[p(device_id), p(&email), p(&bp), p(&sp)],
    )
    .await?;
    Ok(true)
}

pub async fn rows(c: &tokio_postgres::Client) -> Result<Vec<DeviceKeyRow>, DbError> {
    let r = store::query(c, "select device_id, email, box_public, sign_public from climbos_team.device_keys order by device_id", &[]).await?;
    Ok(r.iter()
        .map(|x| DeviceKeyRow {
            device_id: store::text(x, "device_id").unwrap_or_default(),
            email: store::text(x, "email").unwrap_or_default(),
            box_public: store::text(x, "box_public").unwrap_or_default(),
            sign_public: store::text(x, "sign_public").unwrap_or_default(),
        })
        .collect())
}

/// Whether `r`'s signer is a Mac this one knows, with that key, belonging to an Owner or Admin here.
pub async fn signer_trusted(c: &tokio_postgres::Client, r: &Rotation) -> bool {
    let row = store::query_one(
        c,
        "select tm.role from climbos_team.device_keys k
           join auth.users u on lower(u.email) = lower(k.email)
           join public.team_members tm on tm.user_id = u.id
          where k.device_id = $1 and k.sign_public = $2 and lower(k.email) = lower($3)",
        &[p(&r.by_device), p(&r.by_sign_public), p(&r.by_email)],
    )
    .await
    .ok()
    .flatten();
    matches!(row.and_then(|x| store::text(&x, "role")).as_deref(), Some("owner") | Some("admin"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn team_of(device: &str) -> Team {
        let mut t = crypto::new_team(device, "c", "u", None);
        t.team_id = "11111111-2222-4333-8444-555555555555".into();
        t.team_key = crypto::to_base64(&[7u8; 32]);
        t
    }

    fn row(device: &str, email: &str, k: &DeviceKeys) -> DeviceKeyRow {
        DeviceKeyRow { device_id: device.into(), email: email.into(), box_public: k.box_public(), sign_public: k.sign_public() }
    }

    struct Macs {
        owner: DeviceKeys,
        ann: DeviceKeys,
        bob: DeviceKeys,
        rows: Vec<DeviceKeyRow>,
    }

    fn macs() -> Macs {
        let (owner, ann, bob) = (DeviceKeys::generate(), DeviceKeys::generate(), DeviceKeys::generate());
        let rows = vec![row("aaaa000000000001", "owner@x.test", &owner), row("bbbb000000000002", "ann@x.test", &ann), row("cccc000000000003", "Bob@x.test", &bob)];
        Macs { owner, ann, bob, rows }
    }

    #[test]
    fn keys_are_saved_once_and_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let a = DeviceKeys::load_or_create(dir.path()).unwrap();
        let b = DeviceKeys::load_or_create(dir.path()).unwrap();
        assert_eq!((a.box_public(), a.sign_public()), (b.box_public(), b.sign_public()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.path().join(KEY_FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }

    #[test]
    fn a_sealed_key_opens_only_for_its_mac_and_context() {
        let (a, b) = (DeviceKeys::generate(), DeviceKeys::generate());
        let s = seal_to(&a.box_public(), "secret", "t:1:a").unwrap();
        assert_eq!(a.open_sealed(&s, "t:1:a").unwrap(), b"secret");
        assert!(b.open_sealed(&s, "t:1:a").is_err());
        assert!(a.open_sealed(&s, "t:1:b").is_err());
        assert!(a.open_sealed(&s, "t:2:a").is_err());
    }

    #[test]
    fn rotation_rekeys_everyone_but_the_removed_person() {
        let m = macs();
        let team = team_of("aaaa000000000001");
        let plan = plan(&team, &m.owner, "owner@x.test", &m.rows, "bob@x.test", 1).unwrap();
        assert_eq!(plan.team.key_epoch, 1);
        assert_ne!(plan.team.team_key, team.team_key);
        assert_eq!(plan.team.previous_keys, vec![team.team_key.clone()]);
        assert_eq!(plan.rotation.removed_devices, vec!["cccc000000000003".to_string()]);
        assert!(plan.rotation.rekeys.contains_key("bbbb000000000002") && !plan.rotation.rekeys.contains_key("cccc000000000003"));
        assert!(plan.rotation.signature_ok());
        assert_eq!(plan.new_token_hash, token_hash(&team.team_id, &plan.team.team_key).unwrap());
        assert_ne!(plan.new_token_hash, token_hash(&team.team_id, &team.team_key).unwrap());

        // Ann's Mac takes the new key and can still read what the old one sealed.
        let ann_team = Team { device_id: "bbbb000000000002".into(), ..team.clone() };
        let old_sealed = crypto::seal(&crypto::sync_key(&team.team_id, &team.team_key).unwrap(), &json!({ "a": 1 })).unwrap();
        let Verdict::Rekeyed(t) = judge(&ann_team, Some("ann@x.test"), &m.ann, &plan.rotation, true) else { panic!("Ann should be rekeyed") };
        assert_eq!((t.team_key.as_str(), t.key_epoch, t.device_id.as_str()), (plan.team.team_key.as_str(), 1, "bbbb000000000002"));
        let (v, _): (Value, usize) = crypto::open_any(&crypto::sync_keys(&t).unwrap(), &old_sealed).unwrap();
        assert_eq!(v, json!({ "a": 1 }));

        // Bob's Mac learns it was removed; it can't open anyone's copy.
        let bob_team = Team { device_id: "cccc000000000003".into(), ..team.clone() };
        assert_eq!(judge(&bob_team, Some("bob@x.test"), &m.bob, &plan.rotation, true), Verdict::Removed);
        for sealed in plan.rotation.rekeys.values() {
            for d in ["aaaa000000000001", "bbbb000000000002", "cccc000000000003"] {
                assert!(m.bob.open_sealed(sealed, &context(&team.team_id, 1, d)).is_err());
            }
        }
        // A Mac of Bob's that never published keys is caught by his email.
        let bob_old = Team { device_id: "dddd000000000004".into(), ..team.clone() };
        assert_eq!(judge(&bob_old, Some("BOB@x.test"), &DeviceKeys::generate(), &plan.rotation, true), Verdict::Removed);
        // Someone else's Mac without published keys is asked to sign in again, never wiped.
        let carl = Team { device_id: "eeee000000000005".into(), ..team.clone() };
        assert_eq!(judge(&carl, Some("carl@x.test"), &DeviceKeys::generate(), &plan.rotation, true), Verdict::NoCopy);
    }

    #[test]
    fn a_removal_notice_counts_only_when_it_is_signed_by_a_trusted_mac() {
        let m = macs();
        let team = team_of("aaaa000000000001");
        let plan = plan(&team, &m.owner, "owner@x.test", &m.rows, "bob@x.test", 1).unwrap();
        let bob_team = Team { device_id: "cccc000000000003".into(), ..team.clone() };
        // The signer isn't an Owner's or Admin's Mac known here.
        assert_eq!(judge(&bob_team, Some("bob@x.test"), &m.bob, &plan.rotation, false), Verdict::Ignore("signer not an Owner's or Admin's Mac known here"));
        // Tampered after signing: removing Ann instead.
        let mut forged = plan.rotation.clone();
        forged.removed_devices = vec!["bbbb000000000002".into()];
        forged.rekeys.remove("bbbb000000000002");
        let ann_team = Team { device_id: "bbbb000000000002".into(), ..team.clone() };
        assert_eq!(judge(&ann_team, Some("ann@x.test"), &m.ann, &forged, true), Verdict::Ignore("bad signature"));
        // Signed by a key that isn't the one it names.
        let mut resigned = forged.clone();
        resigned.sig = m.bob.sign(&resigned.signed_bytes());
        assert_eq!(judge(&ann_team, Some("ann@x.test"), &m.ann, &resigned, true), Verdict::Ignore("bad signature"));
        // Unsigned, another team, an old key number.
        let mut unsigned = plan.rotation.clone();
        unsigned.sig.clear();
        assert_eq!(judge(&bob_team, Some("bob@x.test"), &m.bob, &unsigned, true), Verdict::Ignore("bad signature"));
        let other = Team { team_id: "another".into(), ..bob_team.clone() };
        assert_eq!(judge(&other, Some("bob@x.test"), &m.bob, &plan.rotation, true), Verdict::Ignore("another team"));
        let newer = Team { key_epoch: 1, ..bob_team.clone() };
        assert_eq!(judge(&newer, Some("bob@x.test"), &m.bob, &plan.rotation, true), Verdict::Ignore("already has this key"));
        // Garbage and unknown versions don't parse.
        assert!(Rotation::parse("not json").is_none());
        assert!(Rotation::parse(&plan.rotation.to_text().replace("\"v\":1", "\"v\":9")).is_none());
        assert_eq!(Rotation::parse(&plan.rotation.to_text()).unwrap(), plan.rotation);
    }

    #[test]
    fn a_mac_that_missed_a_change_of_key_jumps_ahead_with_every_earlier_key() {
        let m = macs();
        let team = team_of("aaaa000000000001");
        let first = plan(&team, &m.owner, "owner@x.test", &m.rows, "bob@x.test", 1).unwrap();
        let second = plan(&first.team, &m.owner, "owner@x.test", &m.rows[..2], "carl@x.test", 2).unwrap();
        let ann_team = Team { device_id: "bbbb000000000002".into(), ..team.clone() };
        let Verdict::Rekeyed(t) = judge(&ann_team, Some("ann@x.test"), &m.ann, &second.rotation, true) else { panic!() };
        assert_eq!(t.key_epoch, 2);
        assert_eq!(t.previous_keys, vec![first.team.team_key.clone(), team.team_key.clone()]);
    }

    #[test]
    fn this_mac_answers_an_old_key_with_the_record_that_retired_it() {
        let dir = tempfile::tempdir().unwrap();
        let m = macs();
        let team = team_of("aaaa000000000001");
        let first = plan(&team, &m.owner, "owner@x.test", &m.rows, "bob@x.test", 1).unwrap();
        let second = plan(&first.team, &m.owner, "owner@x.test", &m.rows, "carl@x.test", 2).unwrap();
        remember(dir.path(), &first.rotation);
        remember(dir.path(), &second.rotation);
        let now = &second.team;
        assert_eq!(record_for_key(dir.path(), now, 0), None);
        assert_eq!(record_for_key(dir.path(), now, 1), Some(second.rotation.to_text()));
        assert_eq!(record_for_key(dir.path(), now, 2), Some(first.rotation.to_text()));
        assert_eq!(record_for_key(dir.path(), now, 3), None);
        set_pending(dir.path(), Some("bob@x.test"));
        assert_eq!(pending(dir.path()).as_deref(), Some("bob@x.test"));
        set_pending(dir.path(), None);
        assert_eq!(pending(dir.path()), None);
    }

    #[test]
    fn removing_yourself_or_no_one_is_refused() {
        let m = macs();
        let team = team_of("aaaa000000000001");
        assert!(plan(&team, &m.owner, "owner@x.test", &m.rows, "Owner@x.test", 1).is_err());
        assert!(plan(&team, &m.owner, "owner@x.test", &m.rows, " ", 1).is_err());
    }
}
