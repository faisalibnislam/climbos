//! Secrets: sealing with the team's key (apps/worker/src/secrets.ts), the keys this Mac keeps
//! (`<data>/local-keys.json`, made by the window's runtime.ts) and the login Keychain (apps/mac/src/engine/directory/
//! secrets.ts, through security-framework instead of /usr/bin/security).
//!
//! Sealed values are exactly the web app's: AES-256-GCM in base64url, `v1.<iv>.<tag>.<body>` with no associated data,
//! `v2.<iv>.<tag>.<body>` with `climbos/<purpose>` as associated data. Never log either side.

use std::path::Path;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::rand::{SecureRandom, SystemRandom};
use serde_json::Value;

/// The keys the window keeps for this Mac (runtime.ts LocalKeys).
#[derive(Debug, Clone, Default)]
pub struct LocalKeys {
    pub secret_key: String,
    pub storage_secret: String,
    pub connections_key: String,
    pub unsubscribe_secret: String,
}

/// `<data>/local-keys.json`, or None before the window made it.
pub fn local_keys(data_dir: &Path) -> Option<LocalKeys> {
    let v: Value = serde_json::from_str(&std::fs::read_to_string(data_dir.join("local-keys.json")).ok()?).ok()?;
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    Some(LocalKeys { secret_key: s("secretKey"), storage_secret: s("storageSecret"), connections_key: s("connectionsKey"), unsubscribe_secret: s("unsubscribeSecret") })
}

/// CONNECTIONS_KEY (32 bytes, base64), or None.
pub fn parse_key(raw: &str) -> Option<[u8; 32]> {
    STANDARD.decode(raw.trim()).ok()?.try_into().ok()
}

/// The team's sealing key on this Mac (CONNECTIONS_KEY): team.json's shared key when this Mac is in a team, so keys
/// another Mac sealed (and that arrived by sync) open here too; otherwise this Mac's own key in local-keys.json.
pub fn connections_key(data_dir: &Path) -> Option<[u8; 32]> {
    let team = std::fs::read_to_string(data_dir.join("team.json")).ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("connectionsKey").and_then(|k| k.as_str()).and_then(parse_key));
    team.or_else(|| parse_key(&local_keys(data_dir)?.connections_key))
}

fn aad(purpose: &str) -> Result<Vec<u8>, String> {
    let ok = !purpose.is_empty() && purpose.len() <= 64 && purpose.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b":._-".contains(&b));
    if !ok {
        return Err("Invalid secret purpose.".into());
    }
    Ok(format!("climbos/{purpose}").into_bytes())
}

fn cipher(key: &[u8; 32]) -> LessSafeKey {
    LessSafeKey::new(UnboundKey::new(&AES_256_GCM, key).expect("a 32-byte key"))
}

/// Seals v1 without a purpose, v2 with one.
pub fn seal(plain: &str, key: &[u8; 32], purpose: Option<&str>) -> Result<String, String> {
    let mut iv = [0u8; 12];
    SystemRandom::new().fill(&mut iv).map_err(|_| "No randomness.".to_string())?;
    let extra = purpose.map(aad).transpose()?.unwrap_or_default();
    let mut body = plain.as_bytes().to_vec();
    let tag = cipher(key).seal_in_place_separate_tag(Nonce::assume_unique_for_key(iv), Aad::from(&extra), &mut body).map_err(|_| "Couldn't seal.".to_string())?;
    let v = if purpose.is_some() { "v2" } else { "v1" };
    Ok(format!("{v}.{}.{}.{}", URL_SAFE_NO_PAD.encode(iv), URL_SAFE_NO_PAD.encode(tag.as_ref()), URL_SAFE_NO_PAD.encode(&body)))
}

/// Opens v1 values for any purpose, v2 values only with the purpose they were sealed for.
pub fn open(sealed: &str, key: &[u8; 32], purpose: Option<&str>) -> Result<String, String> {
    let bad = || "Unrecognised secret format.".to_string();
    let parts: Vec<&str> = sealed.split('.').collect();
    let [v, iv, tag, body] = parts[..] else { return Err(bad()) };
    if (v != "v1" && v != "v2") || iv.is_empty() || tag.is_empty() || body.is_empty() {
        return Err(bad());
    }
    if v == "v2" && purpose.is_none() {
        return Err("This secret was sealed for a purpose; say which.".into());
    }
    let extra = if v == "v2" { aad(purpose.unwrap_or(""))? } else { Vec::new() };
    let d = |s: &str| URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).map_err(|_| bad());
    let iv: [u8; 12] = d(iv)?.try_into().map_err(|_| bad())?;
    let mut data = d(body)?;
    data.extend(d(tag)?);
    let plain = cipher(key).open_in_place(Nonce::assume_unique_for_key(iv), Aad::from(&extra), &mut data).map_err(|_| "Unsupported state or unable to authenticate data".to_string())?;
    String::from_utf8(plain.to_vec()).map_err(|_| bad())
}

// ------------------------------------------------------------------------------------------------ the Keychain

/// Where live database connection passwords go (directory/secrets.ts DB_SECRET_SERVICE).
pub const DB_SECRET_SERVICE: &str = "app.climbos.climbOS.db-connections";
/// errSecItemNotFound.
const NOT_FOUND: i32 = -25300;

fn safe_account(account: &str) -> Result<(), String> {
    let ok = (1..=200).contains(&account.len()) && account.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:@-".contains(&b));
    if ok {
        Ok(())
    } else {
        Err("That connection name can't be used for the Keychain.".into())
    }
}

/// A password from the login Keychain (generic password under `service`), or None when there is none. Items are
/// stored as the TypeScript stored them (`h` and hex), so either side reads the other's.
pub fn keychain_get(service: &str, account: &str) -> Result<Option<String>, String> {
    safe_account(account)?;
    match security_framework::passwords::get_generic_password(service, account) {
        Ok(bytes) => {
            let text = String::from_utf8(bytes).ok().and_then(|t| unhex(&t));
            text.map(Some).ok_or_else(|| "The Keychain item for this connection wasn't saved by climbOS. Connect again with the password.".to_string())
        }
        Err(e) if e.code() == NOT_FOUND => Ok(None),
        Err(e) => Err(format!("The Keychain didn't give the password ({e}).")),
    }
}

/// Saves (or replaces) a password.
pub fn keychain_set(service: &str, account: &str, secret: &str) -> Result<(), String> {
    safe_account(account)?;
    security_framework::passwords::set_generic_password(service, account, hex(secret).as_bytes()).map_err(|e| format!("The Keychain didn't save the password ({e})."))
}

/// Removes a password (nothing to do when there is none).
pub fn keychain_delete(service: &str, account: &str) -> Result<(), String> {
    safe_account(account)?;
    match security_framework::passwords::delete_generic_password(service, account) {
        Err(e) if e.code() != NOT_FOUND => Err(format!("The Keychain didn't remove the password ({e}).")),
        _ => Ok(()),
    }
}

fn hex(s: &str) -> String {
    let mut out = String::from("h");
    for b in s.bytes() {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn unhex(text: &str) -> Option<String> {
    let h = text.trim().strip_prefix('h')?;
    if h.len() % 2 != 0 || !h.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).ok()).collect();
    String::from_utf8(bytes?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seals_like_the_worker() {
        let key = [7u8; 32];
        let v1 = seal("hello", &key, None).unwrap();
        assert!(v1.starts_with("v1."));
        assert_eq!(open(&v1, &key, None).unwrap(), "hello");
        assert_eq!(open(&v1, &key, Some("anything")).unwrap(), "hello");
        let v2 = seal("{\"password\":\"p\"}", &key, Some("connection:woocommerce")).unwrap();
        assert!(v2.starts_with("v2."));
        assert_eq!(open(&v2, &key, Some("connection:woocommerce")).unwrap(), "{\"password\":\"p\"}");
        assert!(open(&v2, &key, None).is_err());
        assert!(open(&v2, &key, Some("connection:other")).is_err());
        assert!(open(&v1, &[8u8; 32], None).is_err());
        assert!(open("v3.a.b.c", &key, None).is_err());
        assert!(seal("x", &key, Some("Bad Purpose")).is_err());
        // Sealed by Node's crypto as apps/worker/src/secrets.ts does, with 32 bytes of 7 as the key.
        assert_eq!(open("v1.KC9zokzDibtB157z.eBE7wiqS9Rkgbs7b8a6Iow.2T7WmOrZEFbHuuHRCch1", &key, None).unwrap(), "hello from node");
        assert_eq!(open("v2.VG5Bo9BAyTdQglF3.YZd8Ac2ms8D-TFSlEs9X0g.2wCof59EArk3IY27", &key, Some("connection:woocommerce")).unwrap(), "purpose test");
    }

    #[test]
    fn keeps_the_typescript_keychain_form() {
        assert_eq!(hex("pass"), "h70617373");
        assert_eq!(unhex("h70617373"), Some("pass".into()));
        assert_eq!(unhex("hzz"), None);
        assert_eq!(unhex("plain"), None);
        assert!(safe_account("conn:abc-1@x").is_ok());
        assert!(safe_account("a b").is_err());
        assert!(keychain_get(DB_SECRET_SERVICE, "bad account").is_err());
    }

    #[test]
    fn reads_local_keys() {
        let dir = std::env::temp_dir().join(format!("climbos-keys-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = STANDARD.encode([9u8; 32]);
        std::fs::write(dir.join("local-keys.json"), format!(r#"{{"secretKey":"sb_secret_x","storageSecret":"s","connectionsKey":"{key}","unsubscribeSecret":"u"}}"#)).unwrap();
        let k = local_keys(&dir).unwrap();
        assert_eq!(k.secret_key, "sb_secret_x");
        assert_eq!(connections_key(&dir), Some([9u8; 32]));
        assert_eq!(parse_key("short"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
