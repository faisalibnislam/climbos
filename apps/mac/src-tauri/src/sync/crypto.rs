//! The team and its encryption: the Rust side of apps/mac/src/engine/sync/team-core.ts, with the same wire formats
//! so Macs on 1.2.x (TypeScript) and 1.5 (Rust), and the relay's stored changes, read each other:
//! - a sealed value is base64 of iv (12 bytes) | GCM tag (16 bytes) | AES-256-GCM ciphertext of the value's JSON;
//! - the sync key is HKDF-SHA-256 of the team key (salt: the team id, info: "climbos-sync-v1"), 32 bytes;
//! - the relay token is base64url (no padding) of HKDF(team key, team id, "climbos-relay-auth-v1");
//! - the team tag is the first 12 hex characters of SHA-256("climbos-team:" + team id).
//!
//! compat.rs checks all of it against fixtures the TypeScript wrote.

use base64::alphabet;
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig, STANDARD, URL_SAFE_NO_PAD};
use base64::engine::DecodePaddingMode;
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// team.json: the team this Mac is in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    pub team_id: String,
    /// 32 bytes, base64. Encrypts sync traffic; only the team's Macs hold it.
    pub team_key: String,
    pub device_id: String,
    /// Shared so every Mac can open connections the others sealed (CONNECTIONS_KEY) and verify unsubscribe links.
    pub connections_key: String,
    pub unsubscribe_secret: String,
    /// The team's sync relay (always used alongside the local network).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
    /// Which team key this is: 0 for the first, one more at every change of key (sync/rotation.rs, when someone is
    /// removed). Left out while 0, so team.json stays what 1.5.10 and earlier write.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub key_epoch: u32,
    /// The team's earlier keys, newest first: changes the relay still holds, and cloud copies of backups, were sealed
    /// with them. Never used to seal anything new.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub previous_keys: Vec<String>,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

impl Team {
    /// The current key first, then the earlier ones.
    pub fn all_keys(&self) -> impl Iterator<Item = &String> {
        std::iter::once(&self.team_key).chain(self.previous_keys.iter())
    }
}

// ---------------------------------------------------------------- bytes

/// Decodes base64 the way the TypeScript's `fromBase64` does: standard or URL-safe letters, padding optional, spaces
/// ignored.
pub fn from_base64(text: &str) -> Result<Vec<u8>, String> {
    const FORGIVING: GeneralPurpose = GeneralPurpose::new(&alphabet::STANDARD, GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent));
    let clean: String = text.chars().filter(|c| !c.is_whitespace()).map(|c| match c {
        '-' => '+',
        '_' => '/',
        c => c,
    }).collect();
    FORGIVING.decode(clean).map_err(|e| format!("Not base64: {e}"))
}

/// Standard base64 with padding.
pub fn to_base64(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

/// base64url without padding (Node's "base64url").
pub fn to_base64_url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut out = vec![0u8; n];
    SystemRandom::new().fill(&mut out).expect("the system's random numbers");
    out
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256(data: &[u8]) -> Vec<u8> {
    ring::digest::digest(&ring::digest::SHA256, data).as_ref().to_vec()
}

pub fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    ring::hmac::sign(&ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key), data).as_ref().to_vec()
}

struct Len32;

impl ring::hkdf::KeyType for Len32 {
    fn len(&self) -> usize {
        32
    }
}

/// HKDF-SHA-256 to 32 bytes, salt and info as UTF-8 (Web Crypto's deriveBits with 256 bits).
pub fn hkdf32(secret: &[u8], salt: &str, info: &str) -> [u8; 32] {
    let prk = ring::hkdf::Salt::new(ring::hkdf::HKDF_SHA256, salt.as_bytes()).extract(secret);
    let mut out = [0u8; 32];
    prk.expand(&[info.as_bytes()], Len32).expect("32 bytes is a valid HKDF length").fill(&mut out).expect("32 bytes");
    out
}

/// A random UUID (version 4), as `crypto.randomUUID()` writes it.
pub fn random_uuid() -> String {
    let mut b = random_bytes(16);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex(&b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

// ---------------------------------------------------------------- the team

/// A new team started on this Mac (the Owner's first one).
pub fn new_team(device_id: &str, connections_key: &str, unsubscribe_secret: &str, relay_url: Option<&str>) -> Team {
    Team {
        team_id: random_uuid(),
        team_key: to_base64(&random_bytes(32)),
        device_id: device_id.to_string(),
        connections_key: connections_key.to_string(),
        unsubscribe_secret: unsubscribe_secret.to_string(),
        relay_url: relay_url.map(str::to_string),
        key_epoch: 0,
        previous_keys: Vec::new(),
    }
}

/// A new Mac id: 16 hex characters.
pub fn new_device_id() -> String {
    hex(&random_bytes(8))
}

/// The team's public tag in network announcements and relay addresses (not the id itself).
pub fn team_tag(team_id: &str) -> String {
    hex(&sha256(format!("climbos-team:{team_id}").as_bytes()))[..12].to_string()
}

/// An AES-256-GCM key for [`seal`] and [`open`].
#[derive(Clone)]
pub struct SealKey([u8; 32]);

impl SealKey {
    pub fn from_raw(raw: [u8; 32]) -> SealKey {
        SealKey(raw)
    }

    fn aead(&self) -> LessSafeKey {
        LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &self.0).expect("a 32-byte key"))
    }
}

/// The key that encrypts sync traffic.
pub fn sync_key(team_id: &str, team_key: &str) -> Result<SealKey, String> {
    Ok(SealKey(hkdf32(&from_base64(team_key)?, team_id, "climbos-sync-v1")))
}

/// The relay's bearer token for the team (apps/relay checks it against the same derivation).
pub fn relay_token(team_id: &str, team_key: &str) -> Result<String, String> {
    Ok(to_base64_url(&hkdf32(&from_base64(team_key)?, team_id, "climbos-relay-auth-v1")))
}

/// Upper case letters and digits only.
pub fn normalise_code(code: &str) -> String {
    code.to_uppercase().chars().filter(|c| c.is_ascii_uppercase() || c.is_ascii_digit()).collect()
}

/// The key that protects the team's settings on their way to a newly paired Mac (pairing codes).
pub fn pairing_key(code: &str, nonce: &str) -> SealKey {
    SealKey(hkdf32(normalise_code(code).as_bytes(), nonce, "climbos-pair-v1"))
}

/// Seals the JSON of a value: base64(iv | tag | ciphertext).
pub fn seal_json(key: &SealKey, json: &str) -> String {
    seal_with_iv(key, json, random_bytes(12).try_into().expect("12 bytes"))
}

pub fn seal<T: Serialize + ?Sized>(key: &SealKey, value: &T) -> Result<String, String> {
    Ok(seal_json(key, &serde_json::to_string(value).map_err(|e| e.to_string())?))
}

fn seal_with_iv(key: &SealKey, json: &str, iv: [u8; 12]) -> String {
    let mut data = json.as_bytes().to_vec();
    let tag = key.aead().seal_in_place_separate_tag(Nonce::assume_unique_for_key(iv), Aad::empty(), &mut data).expect("sealing in memory");
    let mut out = Vec::with_capacity(28 + data.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(tag.as_ref());
    out.extend_from_slice(&data);
    to_base64(&out)
}

/// Opens a sealed value to its JSON text. The error text is Node's, which callers have always shown.
pub fn open_json(key: &SealKey, sealed: &str) -> Result<String, String> {
    const BAD: &str = "Unsupported state or unable to authenticate data";
    let buf = from_base64(sealed).map_err(|_| BAD.to_string())?;
    if buf.len() < 28 {
        return Err(BAD.into());
    }
    let iv: [u8; 12] = buf[..12].try_into().expect("12 bytes");
    // ring wants the tag after the ciphertext.
    let mut joined = Vec::with_capacity(buf.len() - 12);
    joined.extend_from_slice(&buf[28..]);
    joined.extend_from_slice(&buf[12..28]);
    let plain = key.aead().open_in_place(Nonce::assume_unique_for_key(iv), Aad::empty(), &mut joined).map_err(|_| BAD.to_string())?;
    String::from_utf8(plain.to_vec()).map_err(|_| BAD.to_string())
}

pub fn open<T: DeserializeOwned>(key: &SealKey, sealed: &str) -> Result<T, String> {
    serde_json::from_str(&open_json(key, sealed)?).map_err(|e| format!("Unexpected content: {e}"))
}

/// The sync keys of every team key this Mac holds, current first (sync/rotation.rs keeps the earlier ones).
pub fn sync_keys(team: &Team) -> Result<Vec<SealKey>, String> {
    team.all_keys().map(|k| sync_key(&team.team_id, k)).collect()
}

/// Opens a value sealed with the current team key or an earlier one: the relay keeps changes sealed before the key
/// changed. Returns which key opened it (0: the current one).
pub fn open_any<T: DeserializeOwned>(keys: &[SealKey], sealed: &str) -> Result<(T, usize), String> {
    let mut last = String::from("Unsupported state or unable to authenticate data");
    for (i, k) in keys.iter().enumerate() {
        match open_json(k, sealed) {
            Ok(text) => return serde_json::from_str(&text).map(|v| (v, i)).map_err(|e| format!("Unexpected content: {e}")),
            Err(e) => last = e,
        }
    }
    Err(last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn seals_and_opens() {
        let team = new_team("aaaa000000000001", "c", "u", None);
        let key = sync_key(&team.team_id, &team.team_key).unwrap();
        let sealed = seal(&key, &json!({ "a": 1, "b": "é" })).unwrap();
        assert_eq!(open::<Value>(&key, &sealed).unwrap(), json!({ "a": 1, "b": "é" }));
        let other = sync_key(&team.team_id, &to_base64(&random_bytes(32))).unwrap();
        assert_eq!(open::<Value>(&other, &sealed).unwrap_err(), "Unsupported state or unable to authenticate data");
        assert!(open::<Value>(&key, "AAAA").is_err());
    }

    #[test]
    fn earlier_keys_still_open_what_they_sealed() {
        let mut team = new_team("aaaa000000000001", "c", "u", None);
        let old = sync_key(&team.team_id, &team.team_key).unwrap();
        let sealed = seal(&old, &json!({ "x": 1 })).unwrap();
        team.previous_keys.insert(0, team.team_key.clone());
        team.team_key = to_base64(&random_bytes(32));
        team.key_epoch = 1;
        let (v, which): (Value, usize) = open_any(&sync_keys(&team).unwrap(), &sealed).unwrap();
        assert_eq!((v, which), (json!({ "x": 1 }), 1));
        // team.json keeps 1.5.10's shape until the key first changes.
        let fresh = serde_json::to_value(new_team("aaaa000000000001", "c", "u", None)).unwrap();
        assert!(fresh.get("keyEpoch").is_none() && fresh.get("previousKeys").is_none());
        assert_eq!(serde_json::to_value(&team).unwrap()["keyEpoch"], 1);
    }

    #[test]
    fn ids_look_like_the_typescripts() {
        let id = random_uuid();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert_eq!(new_device_id().len(), 16);
        assert_eq!(team_tag("t").len(), 12);
        assert_eq!(normalise_code("ab-12 cd"), "AB12CD");
        assert_eq!(from_base64("_-8").unwrap(), from_base64("/+8=").unwrap());
    }
}
