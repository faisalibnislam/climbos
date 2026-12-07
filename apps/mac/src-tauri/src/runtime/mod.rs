//! The background runtime's lifecycle in Rust (docs/native-rust-plan.md Phase 3): the part of the background window's
//! apps/mac/src/window/runtime.ts that holds the team, sync and sign-in. It starts once native PostgreSQL is ready
//! and keeps:
//! - this Mac's device id and team (device.json, team.json) and the shared keys (local-keys.json), in the same files
//!   and formats as before;
//! - team sync: capture installed, the sync loop (local network first, then the cloud relay), every 3 seconds and at
//!   once when a synced table changes (LISTEN climbos_sync), the sending lease, the sync center;
//! - Google sign-in, the launch-time and 10-minute checks, the local person, Settings › Team;
//! - the launch steps the launch screen shows.
//!
//! Since 1.5.00 this is the only runtime (the background window and its TypeScript are gone).

#[cfg(feature = "app")]
pub mod launch;
pub mod routes;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock, Weak};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;

use crate::account::core::{AccountCore, AccountHost, BoxFut, CHECK_EVERY};
use crate::account::person::{self, LocalUser};
use crate::account::service::{AuthService, Redeemed, TeamBundle, DEFAULT_AUTH_URL};
use crate::account::signin::{sign_in_with_google, OpenBrowser, SignInOptions, SIGN_IN_TIMEOUT};
use crate::account::{bundle_of, parse_identity, team_api, AccountError, Identity, LaunchProgress, SIGNED_OUT_NOTICE};
use crate::db::Service;
use crate::sync::center::{self, message, Answer, Caller, CenterDeps, SyncCenter};
use crate::sync::cloud::{CloudRelay, DEFAULT_RELAY};
use crate::sync::controller::{now_ms, RoundFn, SyncController, SyncState};
use crate::sync::crypto::{self, Team};
use crate::sync::lan::{Lan, LanOptions, Mdns};
use crate::sync::rotation::{self, DeviceKeys, Rotation, Verdict};
use crate::sync::wipe;
use crate::sync::store::{self, p};

/// Which runtime holds team sync and sign-in: always "rust" since 1.5.00 (kept for the status the launch screen and
/// checks read).
pub fn mode() -> &'static str {
    "rust"
}

/// An event for the window and the interface: (topic, payload).
pub type EmitFn = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// What the runtime starts with.
pub struct Config {
    pub data_dir: PathBuf,
    pub device_name: String,
    pub version: String,
    pub platform: String,
    /// CLIMBOS_RELAY_URL: the team's relay when team.json names none.
    pub relay_url: Option<String>,
    /// CLIMBOS_AUTH_URL: the sign-in service.
    pub auth_url: Option<String>,
    /// CLIMBOS_DEV_USER ("Name <email>"): no Google sign-in, this person instead (development and checks).
    pub dev_user: Option<String>,
    /// CLIMBOS_DEV_TEAM=start: start a team at once (development and checks).
    pub dev_team: Option<String>,
    /// Local network sync (CLIMBOS_LAN=off turns it off).
    pub lan: bool,
    pub mdns: Option<Arc<dyn Mdns>>,
    /// Where the LAN server listens: every interface in the app, 127.0.0.1 in tests.
    pub bind: String,
    pub open_browser: OpenBrowser,
    /// Events for the window and the interface: (topic, payload).
    pub emit: EmitFn,
    /// A shell window event: "show_launch" or "focus".
    pub window_event: Arc<dyn Fn(&str) + Send + Sync>,
    /// A macOS notification: (title, body, link).
    pub notify: Option<center::NotifyFn>,
    /// The cloud device (the headless engine, engine.rs): no person signs in here, it is never the chosen sending Mac,
    /// and it takes the sending lease only while no Mac holds it (the relay's standby rule), giving it back as soon as
    /// the chosen Mac asks again.
    pub standby: bool,
    /// Heard when this device starts (true) or stops (false) holding the sending lease.
    pub on_lease: Option<Arc<dyn Fn(bool) + Send + Sync>>,
}

/// How long a granted sending lease lasts at the relay unless renewed (renewed every [`LEASE_EVERY`]).
pub const LEASE_TTL_MS: u64 = 60_000;
/// How often the lease is asked for or renewed.
pub const LEASE_EVERY: Duration = Duration::from_secs(20);
/// The cloud device asks for the lease only with the team's latest changes: a sync round with the relay that worked
/// within this long.
pub const STANDBY_FRESH_MS: u64 = 90_000;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalKeys {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    secret_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    storage_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    connections_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unsubscribe_secret: Option<String>,
}

pub struct Runtime {
    cfg: Config,
    db: Arc<Service>,
    connections_key: String,
    unsubscribe_secret: String,
    device_id: String,
    team: RwLock<Option<Team>>,
    launch: Mutex<LaunchProgress>,
    user: Mutex<Option<LocalUser>>,
    lan: Arc<Lan>,
    cloud: Arc<crate::sync::cloud::CloudRelay>,
    center: OnceLock<Arc<SyncCenter>>,
    controller: Mutex<Arc<SyncController>>,
    pending: AtomicI64,
    is_sender: AtomicBool,
    holds_lease: AtomicBool,
    lease_holder: Mutex<Option<String>>,
    /// When a sync round with the relay last worked (ms; 0: not yet).
    last_round_ok: std::sync::atomic::AtomicU64,
    account: OnceLock<Option<Arc<AccountCore>>>,
    /// This Mac's own key pair (sync/rotation.rs); None if it couldn't be made (then this Mac can't be re-keyed).
    keys: Option<DeviceKeys>,
    /// A signed removal notice arrived: sync stops, and the team's data is erased at the restart (sync/wipe.rs).
    removed: AtomicBool,
    /// When this Mac last asked whether the team's key changed while nobody was signed in, or retried a change of
    /// key that couldn't reach the relay (ms).
    last_probe: AtomicI64,
    last_rotate_try: AtomicI64,
    /// Set once the start-up has finished (the window waits for it).
    started: AtomicBool,
    stopped: AtomicBool,
    tasks: Mutex<Vec<crate::rt::JoinHandle<()>>>,
}

fn log(area: &str, m: &str) {
    eprintln!("[{area}] {m}");
}

impl Runtime {
    fn read(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.cfg.data_dir.join(name)).ok()
    }

    fn write(&self, name: &str, text: &str) {
        write_file(&self.cfg.data_dir, name, text);
    }

    pub fn team(&self) -> Option<Team> {
        self.team.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn user(&self) -> Option<LocalUser> {
        self.user.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn launch(&self) -> LaunchProgress {
        self.launch.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn account(&self) -> Option<Arc<AccountCore>> {
        self.account.get().cloned().flatten()
    }

    pub fn relay_url(&self) -> String {
        self.team().and_then(|t| t.relay_url).or_else(|| self.cfg.relay_url.clone()).unwrap_or_else(|| DEFAULT_RELAY.into())
    }

    pub fn sync_state(&self) -> SyncState {
        self.controller.lock().unwrap_or_else(|e| e.into_inner()).current()
    }

    fn controller(&self) -> Arc<SyncController> {
        self.controller.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn set_launch(&self, mut p: LaunchProgress) {
        // Removed from the team (G43): the sign-in screen says so until someone signs in to a team again.
        if p.step == "needs_signin" && p.removed.is_none() {
            if let Some(n) = wipe::notice(&self.cfg.data_dir) {
                let (title, detail) = wipe::screen_text(&n);
                p.removed = Some(json!({ "title": title, "detail": detail, "erased": n.erased, "by": n.by_email }));
            }
        }
        *self.launch.lock().unwrap_or_else(|e| e.into_inner()) = p.clone();
        (self.cfg.emit)("launch", serde_json::to_value(p).unwrap_or_default());
    }

    fn set_user(&self, u: Option<LocalUser>) {
        *self.user.lock().unwrap_or_else(|e| e.into_inner()) = u.clone();
        // The API's caller (crate::api::auth) is the person signed in here.
        crate::api::auth::person_changed(&serde_json::to_value(&u).unwrap_or_default());
        (self.cfg.emit)("user", json!({ "user": u }));
    }

    fn save_team(&self, t: &Team) {
        self.write("team.json", &serde_json::to_string(t).unwrap_or_default());
    }

    fn set_team(&self, t: Team) {
        self.save_team(&t);
        *self.team.write().unwrap_or_else(|e| e.into_inner()) = Some(t.clone());
        self.lan.set_team(t);
        (self.cfg.emit)("team", self.team_json());
    }

    fn team_json(&self) -> Value {
        match self.team() {
            Some(t) => json!({ "teamId": t.team_id, "deviceId": t.device_id, "isSender": self.is_sender.load(Ordering::SeqCst) }),
            None => Value::Null,
        }
    }

    /// Signed in (Google), or a development person with no sign-in. The cloud device has no person: it is in the team
    /// through its device credentials alone.
    fn signed_in(&self) -> bool {
        if self.cfg.standby {
            return true;
        }
        match self.account() {
            None => true,
            Some(a) => a.identity().is_some(),
        }
    }

    /// The caller for the signed-in person (anon when nobody is).
    pub fn person_caller(&self) -> Caller {
        match self.user() {
            Some(u) => Caller { role: "authenticated".into(), claims: json!({ "sub": u.id, "email": u.email, "role": "authenticated", "aud": "authenticated" }) },
            None => Caller { role: "anon".into(), claims: json!({ "role": "anon" }) },
        }
    }

    async fn refresh_sync_facts(&self) {
        let Ok(c) = self.db.client().await else { return };
        if let Ok(n) = store::pending_count(&c).await {
            self.pending.store(n, Ordering::SeqCst);
        }
        let me = self.team().map(|t| t.device_id).unwrap_or_default();
        let sender = store::query_one(&c, "select is_sender from climbos_team.devices where device_id = $1", &[p(me)]).await.ok().flatten().and_then(|r| r.get("is_sender").and_then(Value::as_bool)).unwrap_or(false);
        self.is_sender.store(sender, Ordering::SeqCst);
    }

    async fn add_device(&self, sender: bool) -> Result<(), String> {
        let c = self.db.client().await.map_err(|e| e.message)?;
        if self.cfg.standby {
            // The cloud device: kind 'cloud', never the chosen sending Mac (a row already there is corrected).
            store::execute(
                &c,
                "insert into climbos_team.devices (device_id, name, is_sender, kind) values ($1, $2, false, 'cloud')
                 on conflict (device_id) do update set kind = 'cloud', is_sender = false where climbos_team.devices.kind <> 'cloud' or climbos_team.devices.is_sender",
                &[p(&self.device_id), p(&self.cfg.device_name)],
            )
            .await
            .map_err(|e| e.message)?;
            return Ok(());
        }
        store::execute(&c, "insert into climbos_team.devices (device_id, name, is_sender) values ($1, $2, $3) on conflict (device_id) do nothing", &[p(&self.device_id), p(&self.cfg.device_name), p(sender.to_string())]).await.map_err(|e| e.message)?;
        Ok(())
    }

    fn new_team(&self) -> Team {
        crypto::new_team(&self.device_id, &self.connections_key, &self.unsubscribe_secret, Some(self.cfg.relay_url.as_deref().unwrap_or(DEFAULT_RELAY)))
    }

    /// Joins the team a sign-in handed out: saves it, starts this Mac's log afresh and copies the team's data from
    /// teammates on this network and the relay.
    pub async fn join_team(&self, bundle: TeamBundle) -> Result<(), String> {
        if self.team().is_some() {
            return Err("This computer is already in a team.".into());
        }
        self.set_launch(LaunchProgress::with("joining_team", "Joining your team"));
        let team = Team { team_id: bundle.team_id, team_key: bundle.team_key, connections_key: bundle.connections_key, unsubscribe_secret: bundle.unsubscribe_secret, device_id: self.device_id.clone(), relay_url: bundle.relay_url, key_epoch: bundle.key_epoch, previous_keys: bundle.previous_keys };
        {
            let c = self.db.client().await.map_err(|e| e.message)?;
            store::reset_log(&c).await.map_err(|e| e.message)?;
        }
        self.set_team(team);
        self.set_launch(LaunchProgress::with("joining_team", "Looking for your team on this network and in the climbOS cloud"));
        let t0 = std::time::Instant::now();
        while self.lan.teammates().is_empty() && t0.elapsed() < Duration::from_secs(3) {
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        let mut copied = 0usize;
        loop {
            let before = copied;
            copied += self.lan.pull_all(&|_, _, _| {}).await.map(|r| r.1).unwrap_or(0);
            copied += self.cloud.round().await.map(|r| r.1).unwrap_or(0);
            self.set_launch(LaunchProgress::with("joining_team", &format!("Copying your team's data · {} changes", crate::sync::center_core::grouped(copied as i64))));
            if copied == before {
                break;
            }
        }
        wipe::clear_notice(&self.cfg.data_dir);
        self.add_device(false).await
    }

    /// Starts a new team on this Mac (the Owner's first one).
    pub async fn create_team(&self) -> Result<TeamBundle, String> {
        if self.team().is_some() {
            return Err("This computer is already in a team.".into());
        }
        let t = self.new_team();
        self.set_team(t.clone());
        self.add_device(true).await?;
        wipe::clear_notice(&self.cfg.data_dir);
        Ok(bundle_of(&t, &self.relay_url()))
    }

    async fn link_person(&self, email: &str, name: Option<&str>, role: &str) -> Result<(), String> {
        let c = self.db.client().await.map_err(|e| e.message)?;
        let u = person::link_local_person(&c, self.user().as_ref(), email, name, role).await.map_err(|e| e.message)?;
        self.set_user(Some(u));
        drop(c);
        self.publish_keys().await;
        Ok(())
    }

    // ------------------------------------------------------------ a new team key when someone is removed (G43)

    /// The email of the person signed in here (Google), else the local person's.
    fn my_email(&self) -> Option<String> {
        self.account().and_then(|a| a.identity()).map(|i| i.email).or_else(|| self.user().map(|u| u.email)).filter(|e| !e.is_empty())
    }

    /// This Mac's public keys in the team's table, with its person's email (sync/rotation.rs).
    async fn publish_keys(&self) {
        let (Some(team), Some(keys), Some(email)) = (self.team(), self.keys.as_ref(), self.my_email()) else { return };
        let Ok(c) = self.db.client().await else { return };
        match rotation::publish(&c, &team.device_id, &email, keys).await {
            Ok(true) => log("sync", "this Mac's keys are in the team's list"),
            Ok(false) => {}
            Err(e) => log("sync", &format!("couldn't publish this Mac's keys: {}", e.message)),
        }
    }

    /// Changes the team key after `email` was removed: the new key sealed to everyone else's Macs, the relay's token
    /// swapped, the record kept for teammates on the local network. If the relay can't be reached it is retried every
    /// minute (rotation-pending.json) until it works.
    pub async fn rotate_after_removal(&self, email: &str) -> Result<(), String> {
        let team = self.team().ok_or("This Mac isn't in a team.")?;
        let keys = self.keys.as_ref().ok_or("This Mac has no keys of its own, so it can't change the team's key.")?;
        let me = self.my_email().ok_or("Sign in first.")?;
        let rows = {
            let c = self.db.client().await.map_err(|e| e.message)?;
            rotation::rows(&c).await.map_err(|e| e.message)?
        };
        let plan = rotation::plan(&team, keys, &me, &rows, email, now_ms())?;
        self.last_rotate_try.store(now_ms() as i64, Ordering::SeqCst);
        match self.cloud.rotate(&team, &plan.new_token_hash, &plan.rotation.to_text(), plan.team.key_epoch).await {
            Ok(()) => {
                rotation::remember(&self.cfg.data_dir, &plan.rotation);
                self.set_team(plan.team.clone());
                rotation::set_pending(&self.cfg.data_dir, None);
                log("sync", &format!("the team's key changed (key {}) after {email} was removed; {} other Macs re-keyed, {} of theirs told", plan.team.key_epoch, plan.rotation.rekeys.len().saturating_sub(1), plan.rotation.removed_devices.len()));
                self.upload_bundle().await;
                self.retry_sync();
                Ok(())
            }
            Err(e) => {
                rotation::set_pending(&self.cfg.data_dir, Some(email));
                // Someone else changed the key first: take theirs, and try again on the next round with it.
                if let Some(text) = self.cloud.take_rotation() {
                    self.handle_rotation(&text).await;
                }
                log("sync", &format!("the team's key couldn't be changed yet ({e}); trying again in a minute"));
                Err(e)
            }
        }
    }

    /// The Owner's (or, with a sign-in service from 1.5.11, an Admin's) Mac keeps the service's join bundle on the
    /// current key, so a Mac that missed the change gets it at its next sign-in.
    async fn upload_bundle(&self) {
        let (Some(team), Some(account)) = (self.team(), self.account()) else { return };
        let Some(id) = account.identity().filter(|i| i.role == "owner" || i.role == "admin") else { return };
        if let Err(e) = account.service().put_team(&id.session, &bundle_of(&team, &self.relay_url())).await {
            log("account", &format!("couldn't put the new team key on the sign-in service: {e}"));
        }
    }

    /// A change-of-key record from the relay or a teammate: take the new key, erase on a removal, or ignore it.
    pub async fn handle_rotation(&self, text: &str) {
        let Some(r) = Rotation::parse(text) else {
            log("sync", "a change-of-key record that doesn't read; ignored");
            return;
        };
        let (Some(team), Some(keys)) = (self.team(), self.keys.as_ref()) else { return };
        let trusted = match self.db.client().await {
            Ok(c) => rotation::signer_trusted(&c, &r).await,
            Err(_) => false,
        };
        match rotation::judge(&team, self.my_email().as_deref(), keys, &r, trusted) {
            Verdict::Rekeyed(t) => {
                rotation::remember(&self.cfg.data_dir, &r);
                self.set_team(t.clone());
                log("sync", &format!("the team's key changed (key {}, by {}): this Mac has the new one", t.key_epoch, r.by_email));
                if self.account().and_then(|a| a.identity()).is_some_and(|i| i.role == "owner") {
                    self.upload_bundle().await;
                }
                self.retry_sync();
            }
            Verdict::Removed => self.removed_from_team(&r),
            Verdict::NoCopy => {
                log("sync", &format!("the team's key changed (key {}) and this Mac has no copy; asking to sign in again", r.epoch));
                if let Some(a) = self.account() {
                    a.sign_in_again(REKEY_NOTICE);
                }
            }
            Verdict::Ignore(why) => log("sync", &format!("a change-of-key record ignored: {why}")),
        }
    }

    /// A verified removal: sync stops now, and the restart erases the team's data before the database opens.
    fn removed_from_team(&self, r: &Rotation) {
        if self.removed.swap(true, Ordering::SeqCst) {
            return;
        }
        let notice = wipe::RemovedNotice { team_id: r.team_id.clone(), by_email: r.by_email.clone(), at: r.at, epoch: r.epoch, erased: false, erased_at: None };
        if let Err(e) = wipe::schedule(&self.cfg.data_dir, &notice) {
            log("team", &format!("removed from the team, but couldn't record it: {e}"));
            self.removed.store(false, Ordering::SeqCst);
            return;
        }
        log("team", &format!("{} removed this Mac's person from the team: erasing the team's data at the restart", r.by_email));
        self.set_launch(LaunchProgress::step("needs_signin"));
        (self.cfg.window_event)("show_launch");
        (self.cfg.window_event)("restart");
    }

    /// Whether this Mac learnt it was removed (tests).
    pub fn was_removed(&self) -> bool {
        self.removed.load(Ordering::SeqCst)
    }

    /// After a round: a record the relay or a teammate answered with, and a change of key still waiting for the relay.
    async fn after_round(&self) {
        if let Some(text) = self.cloud.take_rotation().or_else(|| self.lan.take_rotation()) {
            self.handle_rotation(&text).await;
        }
        if self.removed.load(Ordering::SeqCst) {
            return;
        }
        if let Some(email) = rotation::pending(&self.cfg.data_dir) {
            if now_ms() as i64 - self.last_rotate_try.load(Ordering::SeqCst) >= 60_000 {
                let _ = self.rotate_after_removal(&email).await;
            }
        }
    }

    /// Nobody is signed in here (a removed person's session ends first): once a minute, ask the relay and teammates
    /// only whether the team's key changed, so the removal still reaches this Mac.
    async fn probe_removal(&self) {
        if self.team().is_none() || now_ms() as i64 - self.last_probe.load(Ordering::SeqCst) < 60_000 {
            return;
        }
        self.last_probe.store(now_ms() as i64, Ordering::SeqCst);
        let found = match self.cloud.probe().await {
            Some(t) => Some(t),
            None => self.lan.probe().await,
        };
        if let Some(text) = found {
            self.handle_rotation(&text).await;
        }
    }

    /// The sign-in service's bundle is this team with a newer key (the change happened while this Mac had no copy).
    pub fn adopt_key(&self, b: &TeamBundle) {
        let Some(team) = self.team() else { return };
        if b.team_id != team.team_id || b.key_epoch <= team.key_epoch || crate::sync::crypto::from_base64(&b.team_key).map(|k| k.len()) != Ok(32) {
            return;
        }
        let t = Team { team_key: b.team_key.clone(), key_epoch: b.key_epoch, previous_keys: b.previous_keys.clone(), ..team };
        log("sync", &format!("took the team's new key (key {}) from the sign-in service", t.key_epoch));
        self.set_team(t);
        self.retry_sync();
    }

    fn clear_person(self: &Arc<Self>) {
        let was = self.user();
        self.set_user(None);
        let me = self.clone();
        crate::rt::spawn(async move {
            if let Some(u) = was {
                if let Ok(c) = me.db.client().await {
                    let _ = person::revoke_sessions(&c, &u.id).await;
                }
            }
            if let Some(a) = me.account() {
                a.wait_for_sign_in().await;
                me.set_launch(LaunchProgress::step("ready"));
            }
        });
    }

    // ------------------------------------------------------------ the sending lease

    /// Asks the relay for the sending lease (only the chosen sending Mac asks, and the cloud device). Returns whether
    /// this device holds it.
    pub async fn lease_tick(&self) -> bool {
        if self.team().is_none() || self.stopped.load(Ordering::SeqCst) {
            return self.set_holds(false).await;
        }
        if self.cfg.standby {
            return self.standby_lease_tick().await;
        }
        let sender = self.is_sender.load(Ordering::SeqCst);
        if !sender || !self.signed_in() {
            return self.set_holds(false).await;
        }
        let held = match self.cloud.lease(sender, LEASE_TTL_MS).await {
            Ok(l) => {
                if l.granted != self.holds_lease.load(Ordering::SeqCst) && !l.granted {
                    log("sync", &format!("sending lease with {}", l.holder));
                }
                *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()) = Some(l.holder).filter(|h| !h.is_empty());
                l.granted
            }
            Err(_) => {
                // Can't reach the relay: the chosen sending Mac keeps sending on its own.
                *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()) = None;
                sender
            }
        };
        self.set_holds(held).await
    }

    /// The cloud device's turn: it asks as a standby (never preferred), only with the team's latest changes, and holds
    /// nothing while the relay can't be reached (the chosen Mac may be sending on its own then). The relay refuses a
    /// standby's renewal once the chosen Mac asks again, so the lease goes back within one [`LEASE_EVERY`].
    async fn standby_lease_tick(&self) -> bool {
        let synced = self.last_round_ok.load(Ordering::SeqCst);
        if synced == 0 || now_ms().saturating_sub(synced) > STANDBY_FRESH_MS {
            *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()) = None;
            return self.set_holds(false).await;
        }
        let held = match self.cloud.lease(false, LEASE_TTL_MS).await {
            Ok(l) => {
                if !l.granted && self.holds_lease.load(Ordering::SeqCst) {
                    log("sync", "sending lease given back: a Mac is sending again");
                }
                *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()) = Some(l.holder).filter(|h| !h.is_empty());
                l.granted
            }
            Err(e) => {
                log("sync", &format!("sending lease not asked for: {e}"));
                *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()) = None;
                false
            }
        };
        self.set_holds(held).await
    }

    /// Records whether this device holds the lease: the job runner's cron (crate::api::jobs), the engine's hook, and on
    /// a change this device's row (`sending_since`, synced, so every Mac's sync center can say who sends).
    async fn set_holds(&self, held: bool) -> bool {
        let was = self.holds_lease.swap(held, Ordering::SeqCst);
        // The Rust job runner queues scheduled work only while this device holds the lease (crate::api::jobs).
        crate::api::jobs::set_sending_here(held);
        if was != held {
            log("sync", if held { "sending lease held by this device" } else { "sending lease not held here" });
            if let Some(f) = &self.cfg.on_lease {
                f(held);
            }
            if let Ok(c) = self.db.client().await {
                let sql = "update climbos_team.devices set sending_since = case when $2 then now() else null end, last_seen_at = now() where device_id = $1 and (sending_since is null) = $2";
                if let Err(e) = store::execute(&c, sql, &[p(&self.device_id), p(held.to_string())]).await {
                    log("sync", &format!("couldn't record the lease on this device's row: {}", e.message));
                }
            }
            if !held {
                // What was sent here reaches the relay before the Mac taking over starts.
                self.retry_sync();
            }
        }
        held
    }

    pub fn holds_lease(&self) -> bool {
        self.holds_lease.load(Ordering::SeqCst)
    }

    pub fn retry_sync(&self) {
        self.controller().retry_now();
    }

    pub fn start_sign_in(&self) {
        if let Some(a) = self.account() {
            a.start();
        }
    }

    pub fn cancel_sign_in(&self) {
        if let Some(a) = self.account() {
            a.cancel();
        }
    }

    pub async fn sign_out(&self) {
        if let Some(a) = self.account() {
            a.sign_out().await;
        }
    }

    pub fn is_started(&self) -> bool {
        self.started.load(Ordering::SeqCst)
    }

    /// What the window and the interface read about sync and sign-in (runtime.ts `status()`, without the gateway's
    /// and the jobs' parts). `relayTeam` carries the team key: only for the background window.
    pub fn status(&self) -> Value {
        let team = self.team();
        let cloud = self.cloud.facts();
        json!({
            "mode": "rust",
            "started": self.is_started(),
            "launch": self.launch(),
            "user": self.user(),
            "team": self.team_json(),
            "relayTeam": team.as_ref().map(|t| { let mut v = serde_json::to_value(t).unwrap_or_default(); v["relayUrl"] = json!(self.relay_url()); v }),
            "sync": self.sync_state(),
            "pending": self.pending.load(Ordering::SeqCst),
            "sendingHere": self.holds_lease(),
            "leaseHolder": *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()),
            "teammatesOnline": self.lan.teammates().len(),
            "cloud": { "lastOk": cloud.last_ok, "error": cloud.last_error },
            "keys": {
                "connectionsKey": team.as_ref().map(|t| t.connections_key.clone()).unwrap_or_else(|| self.connections_key.clone()),
                "unsubscribeSecret": team.as_ref().map(|t| t.unsubscribe_secret.clone()).unwrap_or_else(|| self.unsubscribe_secret.clone()),
            },
            "relayUrl": self.relay_url(),
            "deviceId": self.device_id,
        })
    }

    async fn is_owner(&self, caller: &Caller) -> bool {
        center::is_team_admin(&self.db, caller).await.unwrap_or(false)
    }

    /// The endpoints this runtime answers (runtime.ts `localApi`): Settings › Team, sign-out, the sync center, the sync
    /// indicator, Admin › Devices. None: not one of them.
    pub async fn local_api(self: &Arc<Self>, method: &str, path: &str, body: &Value, caller: &Caller) -> Option<Answer> {
        let ours = team_api::handles(path) || path == "/__climbos/session/signout" || center::handles(path) || path == "/__climbos/sync" || path == "/__climbos/sync/retry" || path == "/__climbos/devices" || path.starts_with("/__climbos/devices/");
        if !ours {
            return None;
        }
        if !caller.signed_in() {
            return Some(message(401, "Sign in first."));
        }
        if team_api::handles(path) {
            if let Some(account) = self.account() {
                let (a1, a2) = (account.clone(), account.clone());
                let on_signed_out = move || a1.signed_out_by_service();
                let on_own_role = move |role: String| {
                    let a = a2.clone();
                    crate::rt::spawn(async move { a.own_role_changed(&role).await });
                };
                let me = self.clone();
                let on_removed = move |email: String| -> BoxFut<'static, Result<(), String>> {
                    let me = me.clone();
                    Box::pin(async move { me.rotate_after_removal(&email).await })
                };
                return Some(team_api::team_api(method, path, body, team_api::TeamApiDeps {
                    service: account.service(),
                    identity: account.identity(),
                    db: &self.db,
                    relay: self.team().map(|t| crate::tasks::demo_requests::RelayTarget { team_id: t.team_id, team_key: t.team_key, relay_url: self.relay_url() }),
                    on_signed_out: &on_signed_out,
                    on_own_role: &on_own_role,
                    on_removed: &on_removed,
                }).await);
            }
        }
        if method == "POST" && path == "/__climbos/session/signout" {
            let me = self.clone();
            crate::rt::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                me.sign_out().await;
            });
            return Some((200, json!({ "ok": true })));
        }
        if let Some(a) = center::api(self.center.get().map(|c| c.as_ref()), method, path, body, caller).await {
            return Some(a);
        }
        let me = self.team().map(|t| t.device_id).unwrap_or_default();
        let online: std::collections::HashSet<String> = self.lan.teammates().into_iter().map(|p| p.device_id).collect();
        let c = match self.db.client().await {
            Ok(c) => c,
            Err(e) => return Some(message(500, &e.message)),
        };
        let r: Result<Answer, crate::db::DbError> = async {
            match (method, path) {
                ("GET", "/__climbos/sync") => {
                    let n = store::query_one(&c, "select count(*)::int as n from climbos_team.devices where device_id <> $1", &[p(&me)]).await?.map(|r| store::int(&r, "n")).unwrap_or(0);
                    let cloud = self.cloud.facts();
                    Ok((200, json!({
                        "state": self.sync_state(),
                        "pending": self.pending.load(Ordering::SeqCst),
                        "teammates": n,
                        "teammatesOnline": online.len(),
                        "isSender": self.is_sender.load(Ordering::SeqCst),
                        "sendingHere": self.holds_lease(),
                        "leaseHolder": *self.lease_holder.lock().unwrap_or_else(|e| e.into_inner()),
                        "cloud": { "ok": cloud.last_error.is_none() && cloud.last_ok.is_some(), "lastOk": cloud.last_ok, "error": cloud.last_error },
                    })))
                }
                ("GET", "/__climbos/devices") => {
                    let rows = store::query(&c, "select d.device_id, d.name, d.is_sender, d.added_at::text, coalesce(s.at, d.last_seen_at)::text as last_seen, d.kind, \
                         (d.sending_since is not null and greatest(s.at, d.last_seen_at) > now() - interval '2 minutes') as sending_fresh \
                         from climbos_team.devices d left join climbos_sync.seen s using (device_id) order by d.added_at", &[]).await?;
                    let here = self.holds_lease();
                    let devices: Vec<Value> = rows
                        .into_iter()
                        .map(|mut d| {
                            let id = store::text(&d, "device_id").unwrap_or_default();
                            d.insert("online".into(), json!(id == me || online.contains(&id)));
                            // Who holds the sending lease now: this device knows for itself; others by a fresh `sending_since`.
                            let sending = if id == me { here } else { d.get("sending_fresh").and_then(Value::as_bool).unwrap_or(false) };
                            d.remove("sending_fresh");
                            d.insert("sending".into(), json!(sending));
                            Value::Object(d)
                        })
                        .collect();
                    Ok((200, json!({ "canManage": self.is_owner(caller).await, "thisDevice": self.team().map(|t| t.device_id), "devices": devices })))
                }
                ("POST", "/__climbos/sync/retry") => {
                    self.retry_sync();
                    Ok((200, json!({ "state": self.sync_state() })))
                }
                ("POST", "/__climbos/devices/cloud-setup") => {
                    if !self.is_owner(caller).await {
                        return Ok(message(403, "Only an Owner or Admin can set up cloud sending."));
                    }
                    let Some(team) = self.team() else { return Ok(message(409, "This Mac isn't in a team yet.")) };
                    let mut v = serde_json::to_value(&team).unwrap_or_default();
                    v["deviceId"] = json!(crypto::new_device_id());
                    v["relayUrl"] = json!(self.relay_url());
                    Ok((200, json!({ "teamJson": v.to_string() })))
                }
                ("POST", "/__climbos/devices/sender") => {
                    if !self.is_owner(caller).await {
                        return Ok(message(403, "Only an Owner or Admin can choose the sending Mac."));
                    }
                    let id = body.get("deviceId").and_then(Value::as_str).unwrap_or("").to_string();
                    let kind = store::query(&c, "select kind from climbos_team.devices where device_id = $1", &[p(id.clone())]).await?;
                    if kind.first().and_then(|r| store::text(r, "kind")).as_deref() == Some("cloud") {
                        return Ok(message(409, "The cloud device can't be the sending Mac: it sends only while no Mac does."));
                    }
                    let r = store::query(&c, "update climbos_team.devices set is_sender = (device_id = $1) where exists (select 1 from climbos_team.devices where device_id = $1) returning device_id", &[p(id)]).await?;
                    if r.is_empty() {
                        return Ok(message(404, "No such Mac."));
                    }
                    self.refresh_sync_facts().await;
                    Ok((200, json!({ "ok": true })))
                }
                _ => Ok(message(404, "Not found.")),
            }
        }
        .await;
        Some(r.unwrap_or_else(|e| message(500, &e.message)))
    }

    /// Stops sync, the checks and the LAN server (quit).
    pub fn stop(&self) {
        if self.stopped.swap(true, Ordering::SeqCst) {
            return;
        }
        for t in self.tasks.lock().unwrap_or_else(|e| e.into_inner()).drain(..) {
            t.abort();
        }
        if let Some(a) = self.account() {
            a.cancel();
            a.stop_checks();
        }
        self.controller().stop();
        self.lan.stop();
    }

    fn spawn_every(self: &Arc<Self>, every: Duration, f: impl Fn(Arc<Runtime>) -> BoxFut<'static, ()> + Send + Sync + 'static) {
        let me = Arc::downgrade(self);
        let h = crate::rt::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                let Some(me) = me.upgrade() else { return };
                if me.stopped.load(Ordering::SeqCst) {
                    return;
                }
                f(me).await;
            }
        });
        self.tasks.lock().unwrap_or_else(|e| e.into_inner()).push(h);
    }
}

fn write_file(dir: &std::path::Path, name: &str, text: &str) {
    let path = dir.join(name);
    let tmp = dir.join(format!("{name}.tmp"));
    if let Err(e) = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &path)) {
        log("runtime", &format!("couldn't save {name}: {e}"));
    }
}

// ---------------------------------------------------------------- the account's view of the runtime

struct Host(Weak<Runtime>);

impl Host {
    fn rt(&self) -> Option<Arc<Runtime>> {
        self.0.upgrade()
    }
}

impl AccountHost for Host {
    fn device_id(&self) -> String {
        self.rt().map(|r| r.device_id.clone()).unwrap_or_default()
    }
    fn device_name(&self) -> String {
        self.rt().map(|r| r.cfg.device_name.clone()).unwrap_or_default()
    }
    fn local_team_id(&self) -> Option<String> {
        self.rt()?.team().map(|t| t.team_id)
    }
    fn local_bundle(&self) -> Option<TeamBundle> {
        let rt = self.rt()?;
        rt.team().map(|t| bundle_of(&t, &rt.relay_url()))
    }
    fn set_launch(&self, p: LaunchProgress) {
        if let Some(rt) = self.rt() {
            rt.set_launch(p);
        }
    }
    fn join_team(&self, bundle: TeamBundle) -> BoxFut<'_, Result<(), String>> {
        Box::pin(async move {
            match self.rt() {
                Some(rt) => rt.join_team(bundle).await,
                None => Err("climbOS is stopping.".into()),
            }
        })
    }
    fn create_team(&self) -> BoxFut<'_, Result<TeamBundle, String>> {
        Box::pin(async move {
            match self.rt() {
                Some(rt) => rt.create_team().await,
                None => Err("climbOS is stopping.".into()),
            }
        })
    }
    fn link_person(&self, email: String, name: Option<String>, role: String) -> BoxFut<'_, Result<(), String>> {
        Box::pin(async move {
            let rt = self.rt().ok_or("climbOS is stopping.")?;
            rt.link_person(&email, name.as_deref(), &role).await?;
            (rt.cfg.window_event)("focus");
            Ok(())
        })
    }
    fn apply_own_role(&self, role: String) -> BoxFut<'_, ()> {
        Box::pin(async move {
            let Some(rt) = self.rt() else { return };
            let Some(u) = rt.user() else { return };
            if let Ok(c) = rt.db.client().await {
                let _ = person::apply_team_role(&c, &u.id, &role).await;
            }
        })
    }
    fn clear_person(&self) {
        if let Some(rt) = self.rt() {
            rt.clear_person();
        }
    }
    fn show_sign_in(&self) {
        if let Some(rt) = self.rt() {
            (rt.cfg.window_event)("show_launch");
        }
    }
    fn uploaded_team(&self) -> BoxFut<'_, Option<String>> {
        Box::pin(async move {
            let rt = self.rt()?;
            let c = rt.db.client().await.ok()?;
            person::setting(&c, "auth_team_uploaded").await.ok().flatten()
        })
    }
    fn set_uploaded_team(&self, team_id: String) -> BoxFut<'_, ()> {
        Box::pin(async move {
            let Some(rt) = self.rt() else { return };
            if let Ok(c) = rt.db.client().await {
                let _ = person::set_setting(&c, "auth_team_uploaded", &team_id).await;
            }
        })
    }
    fn save_identity(&self, id: &Identity) {
        if let Some(rt) = self.rt() {
            rt.write("identity.json", &serde_json::to_string(id).unwrap_or_default());
        }
    }
    fn remove_identity(&self) {
        if let Some(rt) = self.rt() {
            let _ = std::fs::remove_file(rt.cfg.data_dir.join("identity.json"));
        }
    }
    fn sign_in(&self, service: Arc<AuthService>, on_progress: Arc<dyn Fn(&str) + Send + Sync>, cancel: Arc<Notify>) -> BoxFut<'_, Result<Redeemed, AccountError>> {
        Box::pin(async move {
            let rt = self.rt().ok_or_else(|| AccountError::Other("climbOS is stopping.".into()))?;
            sign_in_with_google(SignInOptions { service, device_id: rt.device_id.clone(), device_name: rt.cfg.device_name.clone(), open_browser: rt.cfg.open_browser.clone(), on_progress, cancel, timeout: SIGN_IN_TIMEOUT }).await
        })
    }
    fn log(&self, line: &str) {
        log("account", line);
    }
    fn adopt_key(&self, bundle: TeamBundle) -> BoxFut<'_, ()> {
        Box::pin(async move {
            if let Some(rt) = self.rt() {
                rt.adopt_key(&bundle);
            }
        })
    }
}

/// Shown when the team's key changed and this Mac had no copy (it hadn't published its keys yet).
pub const REKEY_NOTICE: &str = "Your team's key changed while this Mac was away. Sign in again to get the new one.";

// ---------------------------------------------------------------- start

/// Starts the runtime on the database service: team, sync, sign-in, in the order runtime.ts did.
pub async fn start(db: Arc<Service>, cfg: Config) -> Result<Arc<Runtime>, String> {
    let read = |name: &str| std::fs::read_to_string(cfg.data_dir.join(name)).ok();

    // The shared keys (the window keeps its own two beside them in the same file).
    let saved: LocalKeys = read("local-keys.json").and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let keys = LocalKeys {
        secret_key: Some(saved.secret_key.clone().unwrap_or_else(|| format!("sb_secret_{}", crypto::to_base64_url(&crypto::random_bytes(24))))),
        storage_secret: Some(saved.storage_secret.clone().unwrap_or_else(|| crypto::to_base64_url(&crypto::random_bytes(32)))),
        connections_key: Some(saved.connections_key.clone().unwrap_or_else(|| crypto::to_base64(&crypto::random_bytes(32)))),
        unsubscribe_secret: Some(saved.unsubscribe_secret.clone().unwrap_or_else(|| crypto::to_base64_url(&crypto::random_bytes(32)))),
    };
    if serde_json::to_value(&saved).ok() != serde_json::to_value(&keys).ok() {
        write_file(&cfg.data_dir, "local-keys.json", &serde_json::to_string(&keys).unwrap_or_default());
    }

    // Team and device.
    let team: Option<Team> = read("team.json").and_then(|t| serde_json::from_str(&t).ok());
    let device_file = read("device.json").and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.get("deviceId").and_then(Value::as_str).map(str::to_string));
    let device_id = match team.as_ref().map(|t| t.device_id.clone()).or(device_file) {
        Some(d) => d,
        None => {
            let d = crypto::new_device_id();
            write_file(&cfg.data_dir, "device.json", &json!({ "deviceId": d }).to_string());
            d
        }
    };
    {
        let c = db.client().await.map_err(|e| e.message)?;
        let fresh = store::query_one(&c, "select 1 as x from pg_namespace where nspname = 'climbos_sync'", &[]).await.map_err(|e| e.message)?.is_none();
        // The team's list of Macs' public keys (sync/rotation.rs), before capture is installed so it syncs.
        rotation::install(&c).await.map_err(|e| format!("Couldn't set up team sync: {e}"))?;
        store::install(&c, &device_id).await.map_err(|e| format!("Couldn't set up team sync: {e}"))?;
        if fresh && team.is_some() {
            store::reset_log(&c).await.map_err(|e| e.message)?;
        }
    }

    let rt = Arc::new_cyclic(|weak: &Weak<Runtime>| {
        let paused = {
            let w = weak.clone();
            // Paused in the sync center, or held while the Owner puts the database back from a backup.
            Arc::new(move || crate::sync::held() || w.upgrade().and_then(|r| r.center.get().map(|c| c.paused())).unwrap_or(false)) as Arc<dyn Fn() -> bool + Send + Sync>
        };
        let lan = Lan::new(db.clone(), team.clone(), &cfg.device_name, LanOptions { mdns: if cfg.lan { cfg.mdns.clone() } else { None }, paused, log: Arc::new(|m| log("sync", m)), bind: cfg.bind.clone() });
        let (wt, wu) = (weak.clone(), weak.clone());
        let cloud = CloudRelay::new(db.clone(), Arc::new(move || wt.upgrade().and_then(|r| r.team())), Arc::new(move || wu.upgrade().map(|r| r.relay_url()).unwrap_or_else(|| DEFAULT_RELAY.into())));
        Runtime {
            connections_key: keys.connections_key.clone().unwrap_or_default(),
            unsubscribe_secret: keys.unsubscribe_secret.clone().unwrap_or_default(),
            device_id: device_id.clone(),
            team: RwLock::new(team.clone()),
            launch: Mutex::new(LaunchProgress::with("starting", "Starting climbOS")),
            user: Mutex::new(None),
            lan,
            cloud,
            center: OnceLock::new(),
            controller: Mutex::new(SyncController::new(None, Arc::new(|| 0))),
            pending: AtomicI64::new(0),
            is_sender: AtomicBool::new(false),
            holds_lease: AtomicBool::new(false),
            lease_holder: Mutex::new(None),
            last_round_ok: std::sync::atomic::AtomicU64::new(0),
            account: OnceLock::new(),
            keys: match DeviceKeys::load_or_create(&cfg.data_dir) {
                Ok(k) => Some(k),
                Err(e) => {
                    log("sync", &format!("this Mac has no keys of its own: {e}"));
                    None
                }
            },
            removed: AtomicBool::new(false),
            last_probe: AtomicI64::new(0),
            last_rotate_try: AtomicI64::new(0),
            started: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            tasks: Mutex::new(Vec::new()),
            db: db.clone(),
            cfg,
        }
    });

    rt.cloud.install().await?;
    rt.lan.set_records_dir(rt.cfg.data_dir.clone());
    if rt.cfg.lan {
        if let Err(e) = rt.lan.start() {
            log("sync", &format!("local network sync is off: {e}"));
        }
    }
    if rt.team().is_none() && rt.cfg.dev_team.as_deref() == Some("start") && !rt.cfg.standby {
        let t = rt.new_team();
        rt.set_team(t);
        rt.add_device(true).await?;
    }
    // This Mac in the team's list of Macs (Admin › Devices), also when team.json came another way than a sign-in here
    // (cloud setup, a copied team.json): a row that's already there keeps its settings.
    if rt.team().is_some() {
        rt.add_device(false).await?;
    }
    rt.refresh_sync_facts().await;

    // The person saved last time.
    {
        let c = db.client().await.map_err(|e| e.message)?;
        let saved = person::setting(&c, "local_user").await.map_err(|e| e.message)?.and_then(|v| serde_json::from_str::<LocalUser>(&v).ok());
        *rt.user.lock().unwrap_or_else(|e| e.into_inner()) = saved;
    }

    // This Mac's public keys in the team's list (sync/rotation.rs), once someone is known here.
    rt.publish_keys().await;

    // Google sign-in (none with a development person).
    let dev_user = rt.cfg.dev_user.as_deref().and_then(|s| {
        let (name, rest) = s.split_once('<')?;
        Some((name.trim().to_string(), rest.trim_end_matches('>').trim().to_lowercase()))
    });
    // The cloud device has no person and no sign-in: it is in the team through its device credentials alone.
    let dev_user = dev_user.filter(|_| !rt.cfg.standby);
    let account = if dev_user.is_none() && !rt.cfg.standby {
        let url = rt.cfg.auth_url.clone().unwrap_or_else(|| DEFAULT_AUTH_URL.into());
        Some(AccountCore::new(Arc::new(AuthService::new(&url)), Arc::new(Host(Arc::downgrade(&rt))), parse_identity(rt.read("identity.json").as_deref())))
    } else {
        None
    };
    let _ = rt.account.set(account.clone());

    // The sync loop: the local network first, then the cloud; nothing moves while sync is paused here.
    let round: RoundFn = {
        let w = Arc::downgrade(&rt);
        Arc::new(move || {
            let w = w.clone();
            Box::pin(async move {
                let Some(rt) = w.upgrade() else { return Ok(()) };
                if rt.removed.load(Ordering::SeqCst) {
                    return Ok(());
                }
                if !rt.signed_in() {
                    rt.probe_removal().await;
                    return Ok(());
                }
                // Nothing moves while the database is being put back from a backup (data/rollback.rs).
                let Some(_gate) = crate::sync::round_gate() else { return Ok(()) };
                let Some(center) = rt.center.get().cloned() else { return Ok(()) };
                let out = center
                    .round(async {
                        let nearby = rt.lan.teammates().len();
                        let pulled = rt.lan.pull_all(&|_, _, _| {}).await.map(|r| r.1).unwrap_or(0);
                        let relayed = rt.cloud.round().await;
                        if relayed.is_ok() {
                            rt.last_round_ok.store(now_ms(), Ordering::SeqCst);
                        }
                        rt.refresh_sync_facts().await;
                        match relayed {
                            Err(e) if nearby == 0 => Err(e),
                            r => Ok((nearby, pulled + r.map(|x| x.1).unwrap_or(0))),
                        }
                    })
                    .await;
                rt.after_round().await;
                out
            })
        })
    };
    let pending = {
        let w = Arc::downgrade(&rt);
        Arc::new(move || w.upgrade().map(|r| r.pending.load(Ordering::SeqCst)).unwrap_or(0))
    };
    let controller = SyncController::new(Some(round), pending);
    {
        let emit = rt.cfg.emit.clone();
        controller.on_change(Arc::new(move |s| emit("sync", json!({ "state": s }))));
    }
    *rt.controller.lock().unwrap_or_else(|e| e.into_inner()) = controller;

    // The sync center.
    let w = Arc::downgrade(&rt);
    let center = SyncCenter::new(CenterDeps {
        db: db.clone(),
        device_id: { let w = w.clone(); Arc::new(move || w.upgrade().and_then(|r| r.team().map(|t| t.device_id))) },
        device_name: rt.cfg.device_name.clone(),
        version: rt.cfg.version.clone(),
        platform: rt.cfg.platform.clone(),
        relay_url: { let w = w.clone(); Arc::new(move || w.upgrade().map(|r| r.relay_url()).unwrap_or_default()) },
        controller: { let w = w.clone(); Arc::new(move || w.upgrade().map(|r| r.sync_state()).unwrap_or(SyncState::NotSetUp { pending: 0 })) },
        cloud: { let w = w.clone(); Arc::new(move || w.upgrade().map(|r| r.cloud.facts())) },
        nearby: { let w = w.clone(); Arc::new(move || w.upgrade().map(|r| r.lan.teammates().into_iter().map(|p| p.device_id).collect()).unwrap_or_default()) },
        network_on: { let w = w.clone(); Arc::new(move || w.upgrade().is_some_and(|r| r.cfg.lan)) },
        is_sender: { let w = w.clone(); Arc::new(move || w.upgrade().is_some_and(|r| r.is_sender.load(Ordering::SeqCst))) },
        sending_here: { let w = w.clone(); Arc::new(move || w.upgrade().is_some_and(|r| r.holds_lease())) },
        lease_holder: { let w = w.clone(); Arc::new(move || w.upgrade().and_then(|r| r.lease_holder.lock().unwrap_or_else(|e| e.into_inner()).clone())) },
        retry_now: { let w = w.clone(); Arc::new(move || if let Some(r) = w.upgrade() { r.retry_sync() }) },
        user_id: { let w = w.clone(); Arc::new(move || w.upgrade().filter(|r| !r.stopped.load(Ordering::SeqCst)).and_then(|r| r.user().map(|u| u.id))) },
        notify: rt.cfg.notify.clone(),
        now: Arc::new(now_ms),
        log: Arc::new(|m| log("sync", m)),
    });
    center.install().await.map_err(|e| e.message)?;
    let _ = rt.center.set(center);

    // Sign-in at launch.
    if let Some(account) = &account {
        if account.identity().is_some() {
            rt.set_launch(LaunchProgress::with("opening_workspace", "Checking your sign-in"));
        }
        let checked = account.check_at_launch().await;
        match (account.identity(), rt.team()) {
            (Some(id), Some(_)) => {
                let linked = rt.user().is_some_and(|u| u.email.eq_ignore_ascii_case(&id.email));
                if !linked {
                    rt.link_person(&id.email, id.name.as_deref(), &id.role).await?;
                }
            }
            _ => {
                account.need_sign_in(if checked == "signed_out" { Some(SIGNED_OUT_NOTICE) } else { None });
                let (a, r) = (account.clone(), Arc::downgrade(&rt));
                crate::rt::spawn(async move {
                    a.wait_for_sign_in().await;
                    if let Some(r) = r.upgrade() {
                        r.set_launch(LaunchProgress::step("ready"));
                    }
                });
            }
        }
        account.start_checks(CHECK_EVERY);
    }
    if let (None, Some((name, email))) = (rt.user(), dev_user.as_ref()) {
        let c = db.client().await.map_err(|e| e.message)?;
        let u = person::ensure_user(&c, email, name).await.map_err(|e| e.message)?;
        person::set_setting(&c, "local_user", &serde_json::to_string(&u).unwrap_or_default()).await.map_err(|e| e.message)?;
        person::admit_to_team(&c, &u.id).await.map_err(|e| e.message)?;
        rt.set_user(Some(u));
        drop(c);
        rt.publish_keys().await;
    }

    // Start syncing: every 3 seconds, and at once when a synced table changes here.
    rt.refresh_sync_facts().await;
    rt.controller().start();
    rt.spawn_every(Duration::from_secs(3), |r| Box::pin(async move { r.retry_sync() }));
    {
        let mut rx = db.subscribe();
        let w = Arc::downgrade(&rt);
        let h = crate::rt::spawn(async move {
            while let Ok((channel, _)) = rx.recv().await {
                let Some(r) = w.upgrade() else { return };
                if channel == "climbos_sync" && !r.stopped.load(Ordering::SeqCst) {
                    r.retry_sync();
                    // A burst of writes is one round, not one per row.
                    tokio::time::sleep(Duration::from_millis(500)).await;
                    while rx.try_recv().is_ok() {}
                }
            }
        });
        rt.tasks.lock().unwrap_or_else(|e| e.into_inner()).push(h);
    }
    rt.spawn_every(Duration::from_secs(60), |r| Box::pin(async move { if let Some(c) = r.center.get() { c.tick().await } }));
    rt.spawn_every(LEASE_EVERY, |r| Box::pin(async move { r.lease_tick().await; }));
    rt.lease_tick().await;
    // The change log (store::prune): erased records each minute, the whole log every ten minutes, never while the
    // database is being put back from a backup.
    {
        let ticks = Arc::new(std::sync::atomic::AtomicU64::new(0));
        rt.spawn_every(Duration::from_secs(60), move |r| {
            let ticks = ticks.clone();
            Box::pin(async move {
                let Some(_gate) = crate::sync::round_gate() else { return };
                let n = ticks.fetch_add(1, Ordering::SeqCst);
                let Ok(c) = r.db.client().await else { return };
                let t0 = std::time::Instant::now();
                let res = if n.is_multiple_of(10) { store::prune(&c).await } else { store::scrub_only(&c).await };
                match res {
                    Ok(p) if p.dropped + p.scrubbed > 0 => log("sync", &format!("change log pruned: {} replaced changes dropped, {} erased records scrubbed ({} ms)", p.dropped, p.scrubbed, t0.elapsed().as_millis())),
                    Ok(_) => {}
                    Err(e) => log("sync", &format!("change log prune failed: {}", e.message)),
                }
            })
        });
    }

    if rt.user().is_some() && (account.is_none() || account.as_ref().is_some_and(|a| a.identity().is_some())) {
        rt.set_launch(LaunchProgress::step("ready"));
    } else if let Some(a) = account.as_ref().filter(|a| a.identity().is_none()) {
        a.need_sign_in(None);
    }
    rt.started.store(true, Ordering::SeqCst);
    (rt.cfg.emit)("started", rt.status());
    Ok(rt)
}

// ---------------------------------------------------------------- the app's runtime

static RUNTIME: OnceLock<Arc<Runtime>> = OnceLock::new();
static STARTING: AtomicBool = AtomicBool::new(false);

/// The app's runtime, once started.
pub fn get() -> Option<Arc<Runtime>> {
    RUNTIME.get().cloned()
}

/// Starts the runtime of the headless cloud engine (engine.rs) and makes it the process's runtime, as [`install`]
/// does for the app.
pub async fn start_headless(db: Arc<Service>, cfg: Config) -> Result<Arc<Runtime>, String> {
    if STARTING.swap(true, Ordering::SeqCst) {
        return Err("The runtime is already starting.".into());
    }
    match start(db, cfg).await {
        Ok(rt) => {
            let _ = RUNTIME.set(rt.clone());
            Ok(rt)
        }
        Err(e) => {
            STARTING.store(false, Ordering::SeqCst);
            Err(e)
        }
    }
}

/// Whether the runtime is starting or started.
pub fn starting() -> bool {
    STARTING.load(Ordering::SeqCst)
}

#[cfg(feature = "app")]
fn host_name() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        // SAFETY: gethostname writes at most buf.len() bytes, NUL-terminated when it fits.
        if unsafe { libc::gethostname(buf.as_mut_ptr().cast(), buf.len()) } == 0 {
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            return String::from_utf8_lossy(&buf[..end]).trim_end_matches(".local").to_string();
        }
    }
    std::env::var("COMPUTERNAME").unwrap_or_else(|_| "Mac".into())
}

/// Starts the app's runtime once native PostgreSQL is ready (lib.rs calls this when the database is ready).
#[cfg(feature = "app")]
pub fn install(app: &tauri::AppHandle, data_dir: PathBuf) {
    let _ = DATA_DIR.set(data_dir.clone());
    if STARTING.swap(true, Ordering::SeqCst) {
        return;
    }
    let Ok(db) = crate::db::service() else {
        STARTING.store(false, Ordering::SeqCst);
        return;
    };
    let env = |k: &str| std::env::var(k).ok().filter(|v| !v.is_empty());
    let (a1, a2, a3, a4) = (app.clone(), app.clone(), app.clone(), app.clone());
    let cfg = Config {
        data_dir,
        device_name: host_name(),
        version: app.package_info().version.to_string(),
        platform: format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        relay_url: env("CLIMBOS_RELAY_URL"),
        auth_url: env("CLIMBOS_AUTH_URL"),
        dev_user: env("CLIMBOS_DEV_USER"),
        dev_team: env("CLIMBOS_DEV_TEAM"),
        lan: env("CLIMBOS_LAN").map(|v| v != "off").unwrap_or(true),
        mdns: Some(Arc::new(crate::sync::lan::SystemMdns)),
        bind: "0.0.0.0".into(),
        open_browser: Arc::new(move |url: &str| {
            use tauri_plugin_opener::OpenerExt;
            a1.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
        }),
        emit: Arc::new(move |topic: &str, payload: Value| {
            // The launch screen hears the runtime's steps directly (launch.rs).
            if topic == "launch" {
                if let Ok(p) = serde_json::from_value::<LaunchProgress>(payload.clone()) {
                    launch::on_runtime_launch(&a2, p);
                }
            }
            // Signed in or out: the API's caller follows (api/auth.rs reads the runtime's person).
            let _ = topic;
        }),
        window_event: Arc::new(move |event: &str| crate::window_event(&a3, &json!({ "event": event }).to_string())),
        standby: false,
        on_lease: None,
        notify: Some(Arc::new(move |title: String, body: String, link: String| {
            let app = a4.clone();
            Box::pin(async move {
                if let Err(e) = crate::alerts::notify(&app, &json!({ "title": title, "body": body, "link": link })) {
                    log("sync", &format!("notification not shown: {e}"));
                }
            })
        })),
    };
    let app = app.clone();
    crate::rt::spawn(async move {
        match start(db, cfg).await {
            Ok(rt) => {
                let launch_now = rt.launch();
                let _ = RUNTIME.set(rt);
                launch::note_started();
                // The interface's bundle on climbos:// (app_scheme.rs), with the RPC names the Rust API answers.
                if !launch::configure_bundle(&app) {
                    log("runtime", "the interface's bundle wasn't found");
                }
                // Steps sent before the runtime was registered, again (the launch screen may have asked meanwhile).
                launch::on_runtime_launch(&app, launch_now);
                log("runtime", "team sync and sign-in run in Rust");
            }
            Err(e) => {
                STARTING.store(false, Ordering::SeqCst);
                log("runtime", &format!("couldn't start team sync and sign-in: {e}"));
                launch::failed(&app, &format!("climbOS couldn't start: {e}"));
            }
        }
    });
}

#[cfg(feature = "app")]
static DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// The launch screen's Retry: starts the runtime again if it couldn't start. True when it's (re)starting.
#[cfg(feature = "app")]
pub fn retry(app: &tauri::AppHandle) -> bool {
    if get().is_some() || starting() {
        return true;
    }
    match DATA_DIR.get() {
        Some(d) => {
            install(app, d.clone());
            starting()
        }
        None => false,
    }
}

/// Quit: stop sync and the LAN server.
pub fn shutdown() {
    if let Some(rt) = get() {
        rt.stop();
    }
}

#[cfg(test)]
mod tests;
