//! Passwords for live database connections (src/engine/directory/secrets.ts, docs/Plan.md 10.14): kept in the
//! operating system's password store, never in the database, files or logs. macOS uses the login Keychain, as
//! generic passwords through the Security framework instead of /usr/bin/security. Items keep the account, label and
//! stored form ("h" and the password's UTF-8 as hex) earlier versions used. Windows plugs in a Credential Manager
//! store behind the same trait later.
//!
//! Items /usr/bin/security created (1.2.x) belong to that tool, so macOS asks once per item whether climbOS may use
//! it. That first prompt can't be skipped: the Keychain decides, not the app. After the person allows it once (Allow
//! or Always Allow), climbOS copies the password to an item of its own under `DB_SECRET_SERVICE` (created by climbOS,
//! so its access list trusts climbOS and nothing asks again), reads the copy back, and only then deletes the old item.
//! Reads try climbOS's own item first, so the old service is read at most once per item. Nothing logs a password.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

/// climbOS's own items (created by climbOS through the Security framework).
pub const DB_SECRET_SERVICE: &str = "app.climbos.climbOS.db-passwords";
/// Where 1.2.x saved them (through /usr/bin/security); read once per item to move it, then deleted.
pub const LEGACY_DB_SECRET_SERVICE: &str = "app.climbos.climbOS.db-connections";

/// The Keychain item's label, as /usr/bin/security wrote it.
const LABEL: &str = "climbOS database connection";

pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, String>;
    fn set(&self, account: &str, secret: &str) -> Result<(), String>;
    fn delete(&self, account: &str) -> Result<(), String>;
}

/// The raw generic-password calls, so the move can be tested with a fake Keychain.
pub trait Keychain: Send + Sync {
    /// The item's data, None when there is none.
    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String>;
    /// Adds the item (or replaces its data when it exists). A new item belongs to the calling app.
    fn write(&self, service: &str, account: &str, label: &str, data: &[u8]) -> Result<(), String>;
    /// Removes the item; Ok when there is none.
    fn remove(&self, service: &str, account: &str) -> Result<(), String>;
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

const NOT_CLIMBOS: &str = "The Keychain item for this connection wasn't saved by climbOS. Connect again with the password.";

fn note(msg: &str, account: &str) {
    // The account is a connection id, never the password.
    eprintln!("[directory] Keychain: {msg} {{\"account\":\"{account}\"}}");
}

/// Database passwords in a Keychain: climbOS's own items, moving 1.2.x's items over on their first read.
pub struct KeychainSecrets<K: Keychain> {
    kc: K,
    service: String,
    legacy: String,
    /// Accounts whose old item this run already tried to delete (finishes a move a crash interrupted, once).
    tidied: Mutex<HashSet<String>>,
}

impl<K: Keychain> KeychainSecrets<K> {
    pub fn with(kc: K, service: &str, legacy: &str) -> Self {
        KeychainSecrets { kc, service: service.to_string(), legacy: legacy.to_string(), tidied: Mutex::new(HashSet::new()) }
    }

    pub fn keychain(&self) -> &K {
        &self.kc
    }

    fn check(&self, account: &str) -> Result<(), String> {
        if !safe(account) {
            return Err("That connection name can't be used for the Keychain.".into());
        }
        Ok(())
    }

    /// Copies an old item's data to climbOS's own item, reads it back, then deletes the old item. Any failure keeps
    /// the old item (the password still works; the move is tried again on the next read).
    fn migrate(&self, account: &str, data: &[u8]) {
        if let Err(e) = self.kc.write(&self.service, account, LABEL, data) {
            note(&format!("couldn't copy the password to climbOS's own item ({e})"), account);
            return;
        }
        match self.kc.read(&self.service, account) {
            Ok(Some(back)) if back == data => match self.kc.remove(&self.legacy, account) {
                Ok(()) => note("moved the password to climbOS's own item", account),
                Err(e) => note(&format!("moved the password; the old item stays ({e})"), account),
            },
            other => {
                let why = match other {
                    Err(e) => e,
                    _ => "the copy read back different".into(),
                };
                let _ = self.kc.remove(&self.service, account);
                note(&format!("kept the old item: {why}"), account);
            }
        }
        self.tidied.lock().unwrap().insert(account.to_string());
    }
}

impl<K: Keychain> SecretStore for KeychainSecrets<K> {
    fn get(&self, account: &str) -> Result<Option<String>, String> {
        self.check(account)?;
        if let Some(data) = self.kc.read(&self.service, account)? {
            // A move a crash interrupted left the old item: delete it once per run (deleting asks for nothing).
            if self.tidied.lock().unwrap().insert(account.to_string()) {
                let _ = self.kc.remove(&self.legacy, account);
            }
            return decode_secret(&String::from_utf8_lossy(&data)).map(Some).ok_or_else(|| NOT_CLIMBOS.to_string());
        }
        // macOS may ask the person here, once, for an item /usr/bin/security created.
        let Some(data) = self.kc.read(&self.legacy, account)? else { return Ok(None) };
        let secret = decode_secret(&String::from_utf8_lossy(&data)).ok_or_else(|| NOT_CLIMBOS.to_string())?;
        self.migrate(account, &data);
        Ok(Some(secret))
    }

    fn set(&self, account: &str, secret: &str) -> Result<(), String> {
        self.check(account)?;
        self.kc.write(&self.service, account, LABEL, encode_secret(secret).as_bytes())?;
        let _ = self.kc.remove(&self.legacy, account);
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<(), String> {
        self.check(account)?;
        let _ = self.kc.remove(&self.service, account);
        let _ = self.kc.remove(&self.legacy, account);
        Ok(())
    }
}

/// The macOS login Keychain through the Security framework.
pub struct SystemKeychain;

#[cfg(target_os = "macos")]
impl Keychain for SystemKeychain {
    fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
        use security_framework::passwords::{generic_password, PasswordOptions};
        match generic_password(PasswordOptions::new_generic_password(service, account)) {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(format!("The Keychain didn't give the password ({}).", said(&e))),
        }
    }

    fn write(&self, service: &str, account: &str, label: &str, data: &[u8]) -> Result<(), String> {
        use security_framework::passwords::{set_generic_password_options, PasswordOptions};
        // No access list given: macOS makes one that trusts the app that creates the item (climbOS, by its code
        // signature and team), so climbOS reads it without asking.
        let mut o = PasswordOptions::new_generic_password(service, account);
        o.set_label(label);
        set_generic_password_options(data, o).map_err(|e| format!("The Keychain didn't save the password ({}).", said(&e)))
    }

    fn remove(&self, service: &str, account: &str) -> Result<(), String> {
        match security_framework::passwords::delete_generic_password(service, account) {
            Err(e) if e.code() != NOT_FOUND => Err(format!("The Keychain didn't remove the password ({}).", said(&e))),
            _ => Ok(()),
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl Keychain for SystemKeychain {
    fn read(&self, _: &str, _: &str) -> Result<Option<Vec<u8>>, String> {
        Err("Saving database passwords needs the macOS Keychain.".into())
    }
    fn write(&self, _: &str, _: &str, _: &str, _: &[u8]) -> Result<(), String> {
        Err("Saving database passwords needs the macOS Keychain.".into())
    }
    fn remove(&self, _: &str, _: &str) -> Result<(), String> {
        Ok(())
    }
}

/// errSecItemNotFound.
#[cfg(target_os = "macos")]
const NOT_FOUND: i32 = -25300;

#[cfg(target_os = "macos")]
fn said(e: &security_framework::base::Error) -> String {
    e.message().unwrap_or_else(|| format!("code {}", e.code()))
}

/// The macOS login Keychain store.
pub type MacKeychain = KeychainSecrets<SystemKeychain>;

impl MacKeychain {
    /// climbOS's own items under `service`; 1.2.x's items under the legacy service move over on first read.
    pub fn new(service: &str) -> MacKeychain {
        KeychainSecrets::with(SystemKeychain, service, LEGACY_DB_SECRET_SERVICE)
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

    /// A Keychain in memory that knows which app owns each item and counts the times macOS would ask the person.
    /// (service, account) -> (data, the app that owns the item).
    type FakeItems = HashMap<(String, String), (Vec<u8>, &'static str)>;

    #[derive(Default)]
    struct FakeKeychain {
        items: Mutex<FakeItems>,
        prompts: Mutex<usize>,
        deny: Mutex<bool>,
        fail_write: Mutex<bool>,
        corrupt_write: Mutex<bool>,
        reads: Mutex<Vec<String>>,
    }

    impl FakeKeychain {
        fn put_legacy(&self, service: &str, account: &str, secret: &str) {
            self.items.lock().unwrap().insert((service.into(), account.into()), (encode_secret(secret).into_bytes(), "security"));
        }
        fn owner(&self, service: &str, account: &str) -> Option<&'static str> {
            self.items.lock().unwrap().get(&(service.to_string(), account.to_string())).map(|i| i.1)
        }
        fn prompts(&self) -> usize {
            *self.prompts.lock().unwrap()
        }
    }

    impl Keychain for FakeKeychain {
        fn read(&self, service: &str, account: &str) -> Result<Option<Vec<u8>>, String> {
            self.reads.lock().unwrap().push(service.to_string());
            let Some((data, owner)) = self.items.lock().unwrap().get(&(service.to_string(), account.to_string())).cloned() else { return Ok(None) };
            if owner != "climbOS" {
                *self.prompts.lock().unwrap() += 1;
                if *self.deny.lock().unwrap() {
                    return Err("The Keychain didn't give the password (denied).".into());
                }
            }
            Ok(Some(data))
        }
        fn write(&self, service: &str, account: &str, _label: &str, data: &[u8]) -> Result<(), String> {
            if *self.fail_write.lock().unwrap() {
                return Err("disk full".into());
            }
            let mut data = data.to_vec();
            if *self.corrupt_write.lock().unwrap() {
                data.push(b'0');
            }
            let mut items = self.items.lock().unwrap();
            // Updating keeps the item's owner (and access list), as the Keychain does.
            let owner = items.get(&(service.to_string(), account.to_string())).map(|i| i.1).unwrap_or("climbOS");
            items.insert((service.into(), account.into()), (data, owner));
            Ok(())
        }
        fn remove(&self, service: &str, account: &str) -> Result<(), String> {
            self.items.lock().unwrap().remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    const ACC: &str = "2f1c0e4e-3c1b-4b8e-9d7a-1f2e3d4c5b6a";

    fn store() -> KeychainSecrets<FakeKeychain> {
        KeychainSecrets::with(FakeKeychain::default(), DB_SECRET_SERVICE, LEGACY_DB_SECRET_SERVICE)
    }

    #[test]
    fn moves_an_old_item_after_one_prompt_and_never_asks_again() {
        let s = store();
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "pa$$ wörd");
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("pa$$ wörd"));
        assert_eq!(s.keychain().prompts(), 1);
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), Some("climbOS"));
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), None, "the old item goes once the copy reads back");
        for _ in 0..3 {
            assert_eq!(s.get(ACC).unwrap().as_deref(), Some("pa$$ wörd"));
        }
        assert_eq!(s.keychain().prompts(), 1);
        // A new run (fresh store over the same Keychain items) asks nothing either.
        let kc = FakeKeychain::default();
        *kc.items.lock().unwrap() = s.keychain().items.lock().unwrap().clone();
        let again = KeychainSecrets::with(kc, DB_SECRET_SERVICE, LEGACY_DB_SECRET_SERVICE);
        assert_eq!(again.get(ACC).unwrap().as_deref(), Some("pa$$ wörd"));
        assert_eq!(again.keychain().prompts(), 0);
    }

    #[test]
    fn a_denied_prompt_keeps_the_old_item_and_moves_nothing() {
        let s = store();
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "secret");
        *s.keychain().deny.lock().unwrap() = true;
        assert!(s.get(ACC).is_err());
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), Some("security"));
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), None);
        *s.keychain().deny.lock().unwrap() = false;
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("secret"));
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), None);
    }

    #[test]
    fn a_failed_or_wrong_copy_keeps_the_old_item() {
        let s = store();
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "secret");
        *s.keychain().fail_write.lock().unwrap() = true;
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("secret"), "the password still works");
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), Some("security"));
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), None);
        *s.keychain().fail_write.lock().unwrap() = false;
        *s.keychain().corrupt_write.lock().unwrap() = true;
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("secret"));
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), Some("security"), "a copy that reads back different is removed");
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), None);
        *s.keychain().corrupt_write.lock().unwrap() = false;
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("secret"));
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), None);
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), Some("climbOS"));
    }

    #[test]
    fn an_interrupted_move_finishes_without_reading_the_old_item() {
        let s = store();
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "old");
        s.keychain().items.lock().unwrap().insert((DB_SECRET_SERVICE.into(), ACC.into()), (encode_secret("old").into_bytes(), "climbOS"));
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("old"));
        assert_eq!(s.keychain().prompts(), 0);
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), None);
        assert!(!s.keychain().reads.lock().unwrap().iter().any(|r| r == LEGACY_DB_SECRET_SERVICE));
    }

    #[test]
    fn saving_and_deleting_use_climbos_items_and_clear_old_ones() {
        let s = store();
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "old");
        s.set(ACC, "new").unwrap();
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), Some("climbOS"));
        assert_eq!(s.keychain().owner(LEGACY_DB_SECRET_SERVICE, ACC), None);
        assert_eq!(s.get(ACC).unwrap().as_deref(), Some("new"));
        s.keychain().put_legacy(LEGACY_DB_SECRET_SERVICE, ACC, "old");
        s.delete(ACC).unwrap();
        assert_eq!(s.get(ACC).unwrap(), None);
        assert_eq!(s.keychain().prompts(), 0);
        assert!(s.get("bad name").is_err() && s.set("bad name", "x").is_err());
        // An old item that isn't in climbOS's stored form is refused and left alone.
        s.keychain().items.lock().unwrap().insert((LEGACY_DB_SECRET_SERVICE.into(), ACC.into()), (b"plain".to_vec(), "security"));
        assert!(s.get(ACC).is_err());
        assert_eq!(s.keychain().owner(DB_SECRET_SERVICE, ACC), None);
    }

    /// Writes to the login Keychain under a test service of its own and removes what it adds; run with
    /// CLIMBOS_TEST_KEYCHAIN=1 (as sources-e2e.test.ts's Keychain case).
    #[test]
    fn round_trips_any_password_through_the_macos_keychain() {
        if !cfg!(target_os = "macos") || std::env::var("CLIMBOS_TEST_KEYCHAIN").as_deref() != Ok("1") {
            return;
        }
        let pid = std::process::id();
        let k = KeychainSecrets::with(SystemKeychain, &format!("app.climbos.climbOS.test-{pid}"), &format!("app.climbos.climbOS.test-legacy-{pid}"));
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
