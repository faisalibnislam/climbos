//! The headless cloud engine (gap G6, docs/cloud-engine.md): climbOS without a window, run on one small always-on
//! Fly.io machine so scheduled outside-world work goes on while every Mac in the team is off (the owner's "cloud
//! fallback always" rule).
//!
//! It is the same code the Mac app runs, without Tauri (`--no-default-features --features engine`):
//! - native PostgreSQL 19 on the machine's volume (postgres.rs: the same start-up, settings and migrations);
//! - team sync through the relay (runtime/, sync/): it joins the team as a device of kind `cloud` with the device
//!   credentials an Owner or Admin made in Admin › Devices › Set up cloud sending (`CLIMBOS_TEAM_JSON`, a secret, never
//!   in the image), has no person and no sign-in, and never syncs over a local network;
//! - the sending lease as a standby (runtime/mod.rs `standby_lease_tick`): it asks only while it has the team's latest
//!   changes; the relay grants it only while no Mac holds it, and refuses its renewal as soon as the chosen sending Mac
//!   asks again, so the lease goes back within one renewal (20 s);
//! - the job runner (api/jobs.rs) with only the kinds in [`ENGINE_KINDS`]: outreach sending, reading replies and
//!   unsubscribes, and the scheduled sends that must not wait for a Mac. No Directory, no local AI models, no paid
//!   lookups. Its jobs run only while it holds the lease; losing it stops them at their next step.
//!
//! Every send keeps the rules it has on a Mac: an outreach email goes out only for a campaign an Owner or Admin
//! approved whose approval still matches (tasks/outreach/send.rs), exactly once (the claim and idempotency key sync
//! with the rest of the row).

use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

use crate::api::jobs::{Registry, Runner, RunnerOptions};
use crate::db::Service;
use crate::runtime::{self, Config, Runtime};
use crate::sync::crypto::Team;

/// The kinds the cloud device runs (and whose cron lines it queues while it holds the lease). Everything else (the
/// Directory, enrichment and paid lookups, local AI, intelligence watches, imports, housekeeping) waits for a Mac.
pub const ENGINE_KINDS: &[&str] = &[
    // The outreach engine: the scheduler, one email per run, replies and bounces, unsubscribes from the relay.
    "outreach_tick",
    "outreach_send",
    "outreach_sync",
    "outreach_unsubscribes_pull",
    // Mailbox health and its automatic pauses, warm-up (only mailboxes an owner opted in), seeds, DMARC reports and the
    // daily sending-domain DNS check: free, and they keep sending safe while no Mac watches.
    "outreach_health",
    "outreach_warmup_tick",
    "outreach_warmup_send",
    "outreach_seeds",
    "outreach_dmarc",
    "outreach_domains_daily",
    // Scheduled sends: journeys, webhooks, notification emails and digests, task reminders, social posts.
    "journey_tick",
    "deliver_webhooks",
    "deliver_notification_emails",
    "alert_digest",
    "task_reminders",
    "publish_due_posts",
    // Ads: launches only what an owner approved, and the guard's pauses (spend limits) while Macs sleep.
    "ads_launch",
    "ads_guard",
];

/// The device name the Macs show (`CLIMBOS_DEVICE_NAME` overrides).
pub const DEFAULT_NAME: &str = "climbOS cloud";
/// The status file `climbos-engine status` prints (in the data folder; no keys in it).
pub const STATUS_FILE: &str = "engine-status.json";

fn log(m: &str) {
    eprintln!("[engine] {m}");
}

// ---------------------------------------------------------------- settings

/// What the engine starts with, from its environment (Fly secrets and fly.toml's [env]).
#[derive(Debug, Clone)]
pub struct Settings {
    pub data_dir: PathBuf,
    pub team: Team,
    pub device_name: String,
    /// CLIMBOS_RELAY_URL: overrides the bundle's relay (a local relay in development).
    pub relay_url: Option<String>,
    pub pg_bin: Option<PathBuf>,
    pub migrations: PathBuf,
}

fn hex_id(s: &str) -> bool {
    (8..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The cloud device's credentials: the team bundle Admin › Devices › Set up cloud sending makes (`teamJson`: the
/// team's id and keys, a device id of its own, the relay). Checked here; never printed.
pub fn parse_team(text: &str) -> Result<Team, String> {
    let team: Team = serde_json::from_str(text.trim()).map_err(|_| "CLIMBOS_TEAM_JSON isn't a team bundle from Admin › Devices › Set up cloud sending.".to_string())?;
    if team.team_id.trim().is_empty() {
        return Err("The team bundle has no team id.".into());
    }
    if !hex_id(&team.device_id) {
        return Err("The team bundle's device id isn't one climbOS made (Set up cloud sending makes a new one).".into());
    }
    if crate::sync::crypto::from_base64(&team.team_key).map(|k| k.len()).unwrap_or(0) != 32 {
        return Err("The team bundle's team key isn't 32 bytes of base64.".into());
    }
    if team.connections_key.trim().is_empty() || team.unsubscribe_secret.trim().is_empty() {
        return Err("The team bundle is missing the team's shared keys.".into());
    }
    Ok(team)
}

/// Reads the settings from environment variables (`vars`, so tests can give their own).
pub fn settings_from(vars: &dyn Fn(&str) -> Option<String>) -> Result<Settings, String> {
    let get = |k: &str| vars(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    let team = parse_team(&get("CLIMBOS_TEAM_JSON").ok_or("Set CLIMBOS_TEAM_JSON to the team bundle from Admin › Devices › Set up cloud sending (docs/cloud-engine.md).")?)?;
    let pg_bin = get("CLIMBOS_PG_BIN").map(PathBuf::from).filter(|d| d.join("postgres").is_file() && d.join("initdb").is_file()).or_else(|| crate::postgres::find_bin(None));
    Ok(Settings {
        data_dir: PathBuf::from(get("CLIMBOS_DATA_DIR").unwrap_or_else(|| "/data".into())),
        team,
        device_name: get("CLIMBOS_DEVICE_NAME").unwrap_or_else(|| DEFAULT_NAME.into()),
        relay_url: get("CLIMBOS_RELAY_URL"),
        pg_bin,
        migrations: get("CLIMBOS_MIGRATIONS_DIR").map(PathBuf::from).filter(|d| d.is_dir()).unwrap_or_else(|| crate::postgres::find_migrations(None)),
    })
}

/// Puts the cloud device's team and device files in the data folder (team.json and device.json, which the runtime
/// reads). A folder that already belongs to another team or device is refused rather than mixed: start on a new volume
/// or use the bundle it was made with.
pub fn prepare_data_dir(dir: &Path, team: &Team) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make the data folder {}: {e}", dir.display()))?;
    if let Some(old) = std::fs::read_to_string(dir.join("team.json")).ok().and_then(|t| serde_json::from_str::<Team>(&t).ok()) {
        if old.team_id != team.team_id {
            return Err("This volume holds another team's data. Use that team's bundle, or start on a new volume.".into());
        }
        if old.device_id != team.device_id {
            return Err("This volume belongs to another cloud device of the team. Use its bundle, or start on a new volume.".into());
        }
    }
    let write = |name: &str, text: String| -> Result<(), String> {
        let tmp = dir.join(format!("{name}.tmp"));
        std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, dir.join(name))).map_err(|e| format!("Couldn't save {name}: {e}"))?;
        #[cfg(unix)]
        crate::postgres::set_mode(&dir.join(name), 0o600).map_err(|e| format!("Couldn't protect {name}: {e}"))?;
        Ok(())
    };
    write("team.json", serde_json::to_string(team).map_err(|e| e.to_string())?)?;
    write("device.json", json!({ "deviceId": team.device_id }).to_string())?;
    // The tasks read the connections key and the unsubscribe secret from local-keys.json (tasks::app_env): the team's
    // shared ones here, so mailbox tokens open and unsubscribe links match the Macs'. The device's own keys stay.
    let mut keys: Value = std::fs::read_to_string(dir.join("local-keys.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).filter(Value::is_object).unwrap_or_else(|| json!({}));
    keys["connectionsKey"] = json!(team.connections_key);
    keys["unsubscribeSecret"] = json!(team.unsubscribe_secret);
    write("local-keys.json", keys.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------- the job runner's kinds

/// The task kind a crontab line queues.
fn cron_kind(line: &str) -> Option<&str> {
    line.split_whitespace().nth(5)
}

/// The engine's registry: [`ENGINE_KINDS`] from the app's own task list (tasks::TASKS, the same code) and their
/// crontab lines (tasks::CRONTAB). Nothing else is registered, so nothing else can run here.
pub fn registry() -> Registry {
    let mut r = Registry::default();
    for (kind, f) in crate::tasks::TASKS.iter().filter(|(k, _)| ENGINE_KINDS.contains(k)) {
        let f = *f;
        r.task(kind, move |job: crate::api::jobs::Job| async move {
            let payload = job.payload.clone();
            f(crate::tasks::ctx_for(job), payload).await.map_err(|e| e.0)
        });
    }
    r.crontab = crate::tasks::CRONTAB.iter().filter(|l| cron_kind(l).is_some_and(|k| ENGINE_KINDS.contains(&k))).map(|l| l.to_string()).collect();
    r
}

// ---------------------------------------------------------------- start

/// The running engine: its team runtime and job runner.
pub struct Engine {
    pub runtime: Arc<Runtime>,
    pub runner: Arc<Runner>,
    pub db: Arc<Service>,
    pub data_dir: PathBuf,
}

/// The runtime's settings for the cloud device: a standby with no person, no local network, no browser and no window.
pub fn runtime_config(s: &Settings, on_lease: Arc<dyn Fn(bool) + Send + Sync>) -> Config {
    Config {
        data_dir: s.data_dir.clone(),
        device_name: s.device_name.clone(),
        version: env!("CARGO_PKG_VERSION").into(),
        platform: format!("cloud {} {}", std::env::consts::OS, std::env::consts::ARCH),
        relay_url: s.relay_url.clone(),
        auth_url: None,
        dev_user: None,
        dev_team: None,
        lan: false,
        mdns: None,
        bind: "127.0.0.1".into(),
        open_browser: Arc::new(|_| Err("The cloud device has no browser.".into())),
        emit: Arc::new(|_, _| {}),
        window_event: Arc::new(|_| {}),
        notify: None,
        standby: true,
        on_lease: Some(on_lease),
    }
}

/// Starts team sync (as the cloud device) and the job runner on a database that is ready. The runner takes jobs only
/// while the lease is held here: it starts paused, resumes when the lease is granted, and on losing it pauses and asks
/// running jobs to stop at their next step (tasks check between side effects, so no email is cut in half).
pub async fn start(db: Arc<Service>, s: &Settings) -> Result<Engine, String> {
    let (want, have) = (ENGINE_KINDS.len(), registry().tasks.len());
    if have != want {
        return Err(format!("This build has {have} of the engine's {want} job kinds."));
    }
    let runner_cell: Arc<OnceLock<Arc<Runner>>> = Arc::new(OnceLock::new());
    let cell = runner_cell.clone();
    let on_lease: Arc<dyn Fn(bool) + Send + Sync> = Arc::new(move |held| {
        let Some(r) = cell.get().cloned() else { return };
        if held {
            log("holding the sending lease: scheduled work runs here");
            r.resume();
        } else {
            log("not holding the sending lease: scheduled work stops here");
            r.pause();
            crate::rt::spawn(async move {
                let n = r.cancel(|_| true).await;
                if n > 0 {
                    log(&format!("{n} running jobs stopped at their next step"));
                }
            });
        }
    });
    // The process's runtime in the binary; tests run several runtimes in one process, so they don't set it.
    #[cfg(not(test))]
    let rt = runtime::start_headless(db.clone(), runtime_config(s, on_lease)).await?;
    #[cfg(test)]
    let rt = runtime::start(db.clone(), runtime_config(s, on_lease)).await?;
    let lease = rt.clone();
    let opts = RunnerOptions {
        concurrency: 2,
        cron_enabled: Arc::new(move || lease.holds_lease()),
        on_gave_up: Arc::new(|kind, attempts, error| log(&format!("job gave up {{\"task\":\"{kind}\",\"attempts\":{attempts},\"error\":{}}}", json!(error)))),
        ..RunnerOptions::default()
    };
    let runner = Runner::new(db.clone(), registry(), opts);
    let _ = runner_cell.set(runner.clone());
    // The lease may have changed hands while the runner was being made: follow it from here.
    if !rt.holds_lease() {
        runner.pause();
    }
    runner.start().await.map_err(|e| format!("The job runner couldn't start: {e}"))?;
    log(&format!("job runner ready with {} kinds; they run only while this device holds the sending lease", ENGINE_KINDS.len()));
    Ok(Engine { runtime: rt, runner, db, data_dir: s.data_dir.clone() })
}

impl Engine {
    /// What `climbos-engine status` shows (and the status file holds): no keys, no people's data.
    pub fn status(&self) -> Value {
        let st = self.runtime.status();
        json!({
            "at": crate::sync::controller::now_ms(),
            "version": env!("CARGO_PKG_VERSION"),
            "deviceId": st["deviceId"],
            "teamId": st["team"]["teamId"],
            "relayUrl": st["relayUrl"],
            "holdsLease": self.runtime.holds_lease(),
            "leaseHolder": st["leaseHolder"],
            "sync": st["sync"],
            "waitingToSend": st["pending"],
            "cloud": st["cloud"],
            "running": self.runner.list().iter().map(|j| json!({ "id": j.id, "kind": j.kind })).collect::<Vec<_>>(),
            "kinds": ENGINE_KINDS,
        })
    }

    /// Writes the status file (every lease tick).
    pub fn write_status(&self) {
        let path = self.data_dir.join(STATUS_FILE);
        let tmp = self.data_dir.join(format!("{STATUS_FILE}.tmp"));
        let text = serde_json::to_string_pretty(&self.status()).unwrap_or_default();
        let _ = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, &path));
    }

    /// Jobs of kinds this device doesn't run (queued here by triggers as teammates' changes arrive) are the Macs' to
    /// run on their own copies; after a week they are dropped here so the table doesn't grow.
    pub async fn drop_foreign_jobs(&self) -> Result<u64, crate::db::DbError> {
        let kinds: Vec<String> = ENGINE_KINDS.iter().map(|k| k.to_string()).collect();
        let c = self.db.client().await?;
        Ok(c.execute("delete from graphile_worker.local_jobs where locked_at is null and not (task_identifier = any($1)) and created_at < now() - interval '7 days'", &[&kinds]).await?)
    }

    /// Stops the runner (running jobs get `grace` to reach a step) and team sync.
    pub async fn stop(&self, grace: Duration) {
        self.runner.stop(grace).await;
        self.runtime.stop();
    }
}

/// `climbos-engine status`: the last status the running engine wrote.
pub fn read_status(dir: &Path) -> Result<String, String> {
    std::fs::read_to_string(dir.join(STATUS_FILE)).map_err(|_| format!("No status yet in {} (is the engine running?)", dir.display()))
}

// ---------------------------------------------------------------- the binary

/// The binary's entry point (src/bin/climbos-engine.rs): `climbos-engine` runs the engine until SIGTERM or SIGINT;
/// `climbos-engine status` prints the running engine's status. Returns the exit code.
#[cfg(feature = "engine")]
pub fn main(args: &[String]) -> i32 {
    let env = |k: &str| std::env::var(k).ok();
    if args.get(1).map(String::as_str) == Some("status") {
        let dir = PathBuf::from(env("CLIMBOS_DATA_DIR").filter(|d| !d.is_empty()).unwrap_or_else(|| "/data".into()));
        return match read_status(&dir) {
            Ok(text) => {
                println!("{text}");
                0
            }
            Err(e) => {
                eprintln!("{e}");
                1
            }
        };
    }
    let settings = match settings_from(&env) {
        Ok(s) => s,
        Err(e) => {
            log(&e);
            return 2;
        }
    };
    // The bundle's keys stay in this process's memory: not in the environment the job kinds read (tasks::env).
    std::env::remove_var("CLIMBOS_TEAM_JSON");
    // SAFETY: getuid has no preconditions.
    if unsafe { libc::getuid() } == 0 {
        log("PostgreSQL won't run as root: run the engine as an ordinary user (the image's `climbos`).");
        return 2;
    }
    crate::fd_limit::raise();
    if let Err(e) = prepare_data_dir(&settings.data_dir, &settings.team) {
        log(&e);
        return 2;
    }
    match crate::datalock::hold(&settings.data_dir) {
        Ok(()) => {}
        Err(crate::datalock::LockError::Held(holder)) => {
            log(&crate::datalock::message(&holder));
            return 2;
        }
        Err(crate::datalock::LockError::Io(e)) => log(&format!("data folder lock: {e}")),
    }
    crate::logfile::install(&settings.data_dir, env!("CARGO_PKG_VERSION"));
    crate::api::install_headless(settings.data_dir.clone());
    log(&format!("climbOS cloud engine {} starting as device {} ({})", env!("CARGO_PKG_VERSION"), settings.team.device_id, settings.device_name));

    let engine: Arc<OnceLock<Arc<Engine>>> = Arc::new(OnceLock::new());
    let (done_tx, done_rx) = std::sync::mpsc::channel::<i32>();
    {
        let (engine, done) = (engine.clone(), done_tx.clone());
        crate::postgres::on_terminate(move || {
            log("asked to stop: stopping cleanly");
            if let Some(e) = engine.get() {
                crate::rt::block_on(e.stop(Duration::from_secs(10)));
            }
            crate::postgres::shutdown(Duration::from_secs(10));
            let _ = done.send(0);
        });
    }
    let host = crate::postgres::Host {
        bin: settings.pg_bin.clone(),
        migrations: settings.migrations.clone(),
        // Each migration's name is one step; the log keeps the rest.
        launch: Arc::new(|_step, detail, progress| {
            if progress.is_none_or(|(done, total)| done == total) {
                log(detail);
            }
        }),
        failed: Arc::new(log),
        app: None,
    };
    let (cell, done) = (engine.clone(), done_tx.clone());
    let settings2 = settings.clone();
    crate::postgres::start(settings.data_dir.clone(), host, move || {
        crate::rt::spawn(async move {
            let db = match crate::db::service() {
                Ok(db) => db,
                Err(e) => {
                    log(&e.message);
                    let _ = done.send(1);
                    return;
                }
            };
            let e = match start(db, &settings2).await {
                Ok(e) => Arc::new(e),
                Err(err) => {
                    log(&format!("couldn't start: {err}"));
                    let _ = done.send(1);
                    return;
                }
            };
            let _ = cell.set(e.clone());
            let mut n = 0u64;
            loop {
                e.write_status();
                // Hourly (every 180 lease ticks of 20 s).
                if n.is_multiple_of(180) {
                    match e.drop_foreign_jobs().await {
                        Ok(k) if k > 0 => log(&format!("dropped {k} week-old jobs this device doesn't run")),
                        Ok(_) => {}
                        Err(err) => log(&format!("couldn't tidy the job table: {err}")),
                    }
                }
                n += 1;
                tokio::time::sleep(runtime::LEASE_EVERY).await;
            }
        });
    });
    // A database that couldn't open ends the process (Fly restarts the machine and shows the log).
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        if let crate::postgres::Status::Failed(_) = crate::postgres::status() {
            let _ = done_tx.send(1);
            return;
        }
    });
    let code = done_rx.recv().unwrap_or(1);
    if code != 0 {
        if let Some(e) = engine.get() {
            crate::rt::block_on(e.stop(Duration::from_secs(5)));
        }
        crate::postgres::shutdown(Duration::from_secs(10));
    }
    code
}

#[cfg(test)]
#[path = "engine_tests.rs"]
mod tests;
