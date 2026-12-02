//! Passwords for live database connections (src/engine/directory/secrets.ts, docs/Plan.md 10.14): kept in the
//! operating system's password store, never in the database, files or logs. macOS uses the login Keychain, as
//! generic passwords under one service, now through the Security framework instead of /usr/bin/security. Items keep
//! the same service, account, label and stored form ("h" and the password's UTF-8 as hex), so passwords saved by
//! earlier versions are found. Windows plugs in a Credential Manager store behind the same trait later.
//!
//! One difference: an item /usr/bin/security created belongs to that tool's partition, so macOS asks the person once
//! per item whether climbOS may use it (Always Allow keeps it). Items saved from here on are climbOS's own.

use std::collections::HashMap;
use std::sync::Mutex;

pub const DB_SECRET_SERVICE: &str = "app.climbos.climbOS.db-connections";

/// The Keychain item's label, as /usr/bin/security wrote it.
const LABEL: &str = "climbOS database connection";

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// The account names the TypeScript allowed (a connection's id).
fn safe(account: &str) -> bool {
    (1..=200).contains(&account.len()) && account.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:@-".contains(&b))
}

/// The stored form: "h" and the password's UTF-8 as lower-case hex (plain ASCII, read back unchanged).
pub fn encode_secret(secret: &str) -> String {
    let mut s = String::with_capacity(1 + secret.len() * 2);
    s.push('h');
    for b in secret.bytes() {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// The password from its stored form; None when the item wasn't saved by climbOS.
pub fn decode_secret(stored: &str) -> Option<String> {
    let hex = stored.trim().strip_prefix('h')?;
    if hex.len() % 2 != 0 || !hex.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0)).collect();
    // Buffer.toString("utf8") puts U+FFFD in place of bad bytes.
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// The macOS login Keychain.
pub struct MacKeychain {
    service: String,
}

impl MacKeychain {
    pub fn new(service: &str) -> MacKeychain {
        MacKeychain { service: service.to_string() }
    }

    fn check(&self, account: &str) -> Result<(), String> {
        if !cfg!(target_os = "macos") {
            return Err("Saving database passwords needs the macOS Keychain.".into());
        }
        if !safe(account) {
            return Err("That connection name can't be used for the Keychain.".into());
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
mod keychain {
    use security_framework::base::Error;
    use security_framework::passwords::{delete_generic_password, generic_password, set_generic_password_options, PasswordOptions};

    /// errSecItemNotFound.
    const NOT_FOUND: i32 = -25300;

    fn said(e: &Error) -> String {
        e.message().unwrap_or_else(|| format!("code {}", e.code()))
    }

    pub fn get(service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
        match generic_password(PasswordOptions::new_generic_password(service, account)) {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("The Keychain didn't give the password ({}).", said(&e))),
        }
    }

    pub fn set(service: &str, account: &str, label: &str, data: &[u8]) -> Result<(), String> {
        let mut o = PasswordOptions::new_generic_password(service, account);
        o.set_label(label);
        set_generic_password_options(data, o).map_err(|e| format!("The Keychain didn't save the password ({}).", said(&e)))
    }

    pub fn delete(service: &str, account: &str) {
        let _ = delete_generic_password(service, account);
    }
}

#[cfg(target_os = "macos")]
impl SecretStore for MacKeychain {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        self.check(account)?;
        let Some(data) = keychain::get(&self.service, account)? else { return Ok(None) };
        let text = String::from_utf8_lossy(&data);
        decode_secret(&text).map(Some).ok_or_else(|| "The Keychain item for this connection wasn't saved by climbOS. Connect again with the password.".to_string())
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.check(account)?;
        keychain::set(&self.service, account, LABEL, encode_secret(secret).as_bytes())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        self.check(account)?;
        keychain::delete(&self.service, account);
        Ok(())
    }
}

#[cfg(not(target_os = "macos"))]
impl SecretStore for MacKeychain {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        self.check(account).map(|_| None)
    }
    fn set(&self, account: &str, _secret: &str) -> Result<(), String> {
        self.check(account)
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.check(account)
    }
}

/// For tests (and platforms without a store yet): kept in memory only.
#[derive(Default)]
pub struct MemorySecrets {
    pub all: Mutex<HashMap<String, String>>,
}

impl SecretStore for MemorySecrets {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        Ok(self.all.lock().unwrap().get(account).cloned())
    }
    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.all.lock().unwrap().insert(account.to_string(), secret.to_string());
        Ok(())
    }
    fn delete(&self, account: &str) -> Result<(), String> {
        self.all.lock().unwrap().remove(account);
        Ok(())
    }
}

/// The store for this platform.
pub fn platform_secrets() -> Box<dyn SecretStore> {
    if cfg!(target_os = "macos") {
        Box::new(MacKeychain::new(DB_SECRET_SERVICE))
    } else {
        Box::new(MemorySecrets::default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stored_form_and_account_names() {
        assert_eq!(encode_secret("pa$$ wörd"), "h706124242077c3b67264");
        assert_eq!(decode_secret("h706124242077c3b67264\n").as_deref(), Some("pa$$ wörd"));
        assert_eq!(decode_secret(&encode_secret("")).as_deref(), Some(""));
        assert_eq!(decode_secret("plain"), None);
        assert_eq!(decode_secret("hABC"), None);
        assert!(safe("2f1c0e4e-3c1b-4b8e-9d7a-1f2e3d4c5b6a") && !safe("") && !safe("a b") && !safe(&"x".repeat(201)));
        let m = MemorySecrets::default();
        m.set("a", "s3cret").unwrap();
        assert_eq!(m.get("a").unwrap().as_deref(), Some("s3cret"));
        m.delete("a").unwrap();
        assert_eq!(m.get("a").unwrap(), None);
    }

    /// Writes to the login Keychain under a test service of its own and removes what it adds; run with
    /// CLIMBOS_TEST_KEYCHAIN=1 (as sources-e2e.test.ts's Keychain case).
    #[test]
    fn round_trips_any_password_through_the_macos_keychain() {
        if !cfg!(target_os = "macos") || std::env::var("CLIMBOS_TEST_KEYCHAIN").as_deref() != Ok("1") {
            return;
        }
        let k = MacKeychain::new(&format!("app.climbos.climbOS.test-{}", std::process::id()));
        let account = "00000000-0000-4000-8000-000000000001";
        assert!(k.set("bad name", "x").is_err());
        for pw in ["simple", "with spaces and 'quotes' \"double\" \\ back", "ünïcødé 🔑", "-w h00 -s evil\nadd-generic-password", ""] {
            k.set(account, pw).unwrap();
            assert_eq!(k.get(account).unwrap().as_deref(), Some(pw));
        }
        k.delete(account).unwrap();
        assert_eq!(k.get(account).unwrap(), None);
        k.delete(account).unwrap();
    }
}
