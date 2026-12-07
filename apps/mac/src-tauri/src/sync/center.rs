//! The sync center behind the top bar's sync icon: the Rust side of apps/mac/src/engine/sync/center.ts. One cheap
//! status for the icon and its popup, the item lists behind each count, Sync now, Retry, Pause (this Mac, or another
//! Mac for Owners and Admins), Copy diagnostics, and the 15-minute alert rule through the bell and the Mac notifier.
//! The endpoints (`/__climbos/sync/…`) answer with the same JSON as the TypeScript.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use super::center_core::*;
use super::cloud::RelayFacts;
use super::controller::SyncState;
use super::store::{self, p, Row};
use crate::db::{as_role, DbError, Role, Service};

/// Who is asking: the role and JWT claims of the request (the TypeScript's `Caller`).
#[derive(Debug, Clone, PartialEq)]
pub struct Caller {
    pub role: String,
    pub claims: Value,
}

impl Caller {
    pub fn sub(&self) -> Option<&str> {
        self.claims.get("sub").and_then(Value::as_str).filter(|s| !s.is_empty())
    }
    pub fn signed_in(&self) -> bool {
        self.role == "authenticated" && self.sub().is_some()
    }
}

/// An endpoint's answer: status and JSON body.
pub type Answer = (u16, Value);

pub fn message(status: u16, text: &str) -> Answer {
    (status, json!({ "message": text }))
}

type BoxFut<T> = Pin<Box<dyn Future<Output = T> + Send>>;
/// A macOS notification: (title, body, link).
pub type NotifyFn = Arc<dyn Fn(String, String, String) -> BoxFut<()> + Send + Sync>;

pub struct CenterDeps {
    pub db: Arc<Service>,
    /// This Mac's id in the team (None: not in a team).
    pub device_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    pub device_name: String,
    pub version: String,
    pub platform: String,
    pub relay_url: Arc<dyn Fn() -> String + Send + Sync>,
    pub controller: Arc<dyn Fn() -> SyncState + Send + Sync>,
    pub cloud: Arc<dyn Fn() -> Option<RelayFacts> + Send + Sync>,
    /// Teammates' Macs found on this network right now.
    pub nearby: Arc<dyn Fn() -> Vec<String> + Send + Sync>,
    pub network_on: Arc<dyn Fn() -> bool + Send + Sync>,
    pub is_sender: Arc<dyn Fn() -> bool + Send + Sync>,
    pub sending_here: Arc<dyn Fn() -> bool + Send + Sync>,
    pub lease_holder: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    pub retry_now: Arc<dyn Fn() + Send + Sync>,
    /// The person signed in on this Mac (alerts go to them).
    pub user_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    pub notify: Option<NotifyFn>,
    pub now: Arc<dyn Fn() -> u64 + Send + Sync>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
}

const SETTING_PAUSE: &str = "sync_paused";
const SETTING_ALERTS: &str = "sync_center_alerts";
/// A teammate's Mac not seen for this long is a problem.
pub const AWAY_AFTER_MS: u64 = 3 * 24 * 3_600_000;
/// Each Mac publishes its heartbeat and report this often (and sooner when its state changes).
const HEARTBEAT_MS: u64 = 15 * 60_000;
const HEARTBEAT_MIN_MS: u64 = 2 * 60_000;
/// Another device's own "I hold the sending lease" record counts while it was heard from within this long (two
/// heartbeats): one that stopped without giving the lease back has lost it at the relay long before.
const SENDING_FRESH_MS: u64 = 2 * HEARTBEAT_MS;
const ITEMS_PAGE: usize = 50;

/// What the sync center calls each running Directory job.
fn directory_job_label(kind: &str) -> &'static str {
    match kind {
        "directory_import" => "Directory import",
        "directory_company_import" => "Company dataset import",
        "directory_enrich" => "Directory enrichment",
        "directory_rebuild" => "Directory rebuild",
        "directory_delete" => "Directory deletion",
        "directory_bulk_decide" => "Duplicates, merging in bulk",
        "directory_unmerge" => "Duplicates, undoing a merge",
        "directory_ai_clean" => "Directory AI clean-up",
        "directory_promote_extras" => "Directory, promoting kept columns",
        "directory_match_recheck" => "Duplicates, re-checking with the new rules",
        "directory_dup_ai" => "Duplicates, checking with local AI",
        _ => "Directory job",
    }
}

// ---------------------------------------------------------------- arrivals (arrivals.ts)

static ARRIVALS: Mutex<(Option<u64>, u64)> = Mutex::new((None, 0));

/// Rows from elsewhere were written into this Mac's data: the window reloads its views when the time moves.
pub fn note_arrived(count: usize, now: u64) {
    if count == 0 {
        return;
    }
    let mut g = ARRIVALS.lock().unwrap_or_else(|e| e.into_inner());
    g.1 += count as u64;
    g.0 = Some(now.max(g.0.unwrap_or(0) + 1));
}

pub fn last_arrival() -> Option<u64> {
    ARRIVALS.lock().unwrap_or_else(|e| e.into_inner()).0
}

fn ms(r: &Row, k: &str) -> Option<u64> {
    store::text(r, k).and_then(|s| s.parse::<f64>().ok()).map(|v| v as u64)
}

fn host_of(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(|h| match u.port() {
        Some(p) => format!("{h}:{p}"),
        None => h.to_string(),
    })).unwrap_or_else(|| "unknown".into())
}

#[derive(Default)]
struct Flags {
    profiles: bool,
    directory_jobs: bool,
    notifications: bool,
    members: bool,
}

#[derive(Clone)]
struct CountsCache {
    key: String,
    send: Vec<TypeCount>,
    failed: Vec<TypeCount>,
    failed_since: Option<u64>,
    conflicts: Vec<TypeCount>,
}

#[derive(Default)]
struct State {
    own_pause: Option<Option<u64>>,
    remote_pause: Option<(Option<u64>, Option<String>)>,
    counts: Option<CountsCache>,
    admin: HashMap<String, (u64, bool)>,
    flags: Option<Arc<Flags>>,
    errors: Vec<RecentError>,
    last_synced_at: Option<u64>,
    last_network_pull_at: Option<u64>,
    last_heartbeat: Option<(u64, SyncOverall)>,
}

pub struct SyncCenter {
    d: CenterDeps,
    s: Mutex<State>,
    ticking: AtomicBool,
}

impl SyncCenter {
    pub fn new(d: CenterDeps) -> Arc<SyncCenter> {
        Arc::new(SyncCenter { d, s: Mutex::new(State::default()), ticking: AtomicBool::new(false) })
    }

    fn st<T>(&self, f: impl FnOnce(&mut State) -> T) -> T {
        f(&mut self.s.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn now(&self) -> u64 {
        (self.d.now)()
    }

    /// Adds the devices row's sync columns (synced to every Mac; older Macs ignore them) and reads the pause.
    pub async fn install(&self) -> Result<(), DbError> {
        let c = self.d.db.client().await?;
        c.batch_execute(
            "create schema if not exists climbos_local;
             create table if not exists climbos_local.settings (key text primary key, value text not null);
             alter table climbos_team.devices add column if not exists last_seen_at timestamptz;
             alter table climbos_team.devices add column if not exists app_version text;
             alter table climbos_team.devices add column if not exists sync_report jsonb;
             alter table climbos_team.devices add column if not exists paused_until timestamptz;
             alter table climbos_team.devices add column if not exists paused_by text;",
        )
        .await?;
        let saved = store::query_one(&c, "select value from climbos_local.settings where key = $1", &[p(SETTING_PAUSE)]).await?.and_then(|r| store::text(&r, "value"));
        let own = saved.and_then(|s| serde_json::from_str::<Value>(&s).ok()).map(|v| v.get("until").and_then(Value::as_f64).map(|u| u as u64));
        self.st(|s| s.own_pause = own);
        self.read_remote_pause().await
    }

    async fn read_remote_pause(&self) -> Result<(), DbError> {
        let Some(me) = (self.d.device_id)() else {
            self.st(|s| s.remote_pause = None);
            return Ok(());
        };
        let c = self.d.db.client().await?;
        let row = store::query_one(&c, "select (extract(epoch from paused_until) * 1000)::bigint::text as until, paused_by as by from climbos_team.devices where device_id = $1", &[p(me)]).await?;
        let rp = row.and_then(|r| ms(&r, "until").map(|u| (Some(u), store::text(&r, "by"))));
        self.st(|s| s.remote_pause = rp);
        Ok(())
    }

    /// Whether sync is paused on this Mac right now (checked before every round; no database call).
    pub fn paused(&self) -> bool {
        let now = self.now();
        self.st(|s| pause_active(s.own_pause, now) || pause_active(s.remote_pause.as_ref().map(|r| r.0), now))
    }

    fn pause_state(&self) -> Option<PauseState> {
        let now = self.now();
        self.st(|s| {
            let own = s.own_pause.filter(|o| pause_active(Some(*o), now));
            let remote = s.remote_pause.clone().filter(|r| pause_active(Some(r.0), now));
            // The later of the two holds.
            if let Some(o) = own {
                let wins = match (&o, &remote) {
                    (None, _) | (_, None) => true,
                    (Some(ou), Some((ru, _))) => ru.is_some_and(|ru| *ou >= ru),
                };
                if wins {
                    return Some(PauseState { until: o, by: "you".into(), by_name: None });
                }
            }
            remote.map(|(until, by_name)| PauseState { until, by: "admin".into(), by_name })
        })
    }

    /// Runs one sync round unless sync is paused, and notes how it went. `run` returns (teammates nearby, applied).
    pub async fn round<F: Future<Output = Result<(usize, usize), String>>>(&self, run: F) -> Result<(), String> {
        if self.paused() {
            return Ok(());
        }
        let r = run.await;
        let out = match r {
            Ok((nearby, applied)) => {
                let now = self.now();
                // Teammates' rows written here: the window reloads its views.
                note_arrived(applied, now);
                let cloud_ok = (self.d.cloud)().is_some_and(|c| c.last_error.is_none());
                self.st(|s| {
                    if nearby > 0 {
                        s.last_network_pull_at = Some(now);
                    }
                    if nearby > 0 || cloud_ok {
                        s.last_synced_at = Some(now);
                    }
                });
                Ok(())
            }
            Err(e) => {
                self.note_error("sync", &e);
                Err(e)
            }
        };
        let _ = self.read_remote_pause().await;
        out
    }

    fn note_error(&self, source: &str, message: &str) {
        let now = self.now();
        self.st(|s| {
            if let Some(last) = s.errors.first_mut() {
                if last.source == source && last.message == message {
                    last.at = now;
                    return;
                }
            }
            s.errors.insert(0, RecentError { at: now, source: source.into(), message: message.into() });
            s.errors.truncate(20);
        });
    }

    async fn flags(&self) -> Result<Arc<Flags>, DbError> {
        if let Some(f) = self.st(|s| s.flags.clone()) {
            return Ok(f);
        }
        let c = self.d.db.client().await?;
        let r = store::query_one(
            &c,
            "select to_regclass('public.profiles') is not null as p, to_regclass('public.directory_jobs') is not null as d,
                    to_regclass('public.notifications') is not null as n, to_regclass('public.workspace_members') is not null as m",
            &[],
        )
        .await?
        .unwrap_or_default();
        let b = |k: &str| r.get(k).and_then(Value::as_bool).unwrap_or(false);
        let f = Arc::new(Flags { profiles: b("p"), directory_jobs: b("d"), notifications: b("n"), members: b("m") });
        self.st(|s| s.flags = Some(f.clone()));
        Ok(f)
    }

    /// Owner or Admin, checked as the caller (cached 30 s).
    pub async fn is_admin(&self, caller: &Caller) -> bool {
        let key = caller.sub().unwrap_or("").to_string();
        let now = self.now();
        if let Some((at, ok)) = self.st(|s| s.admin.get(&key).copied()) {
            if now - at < 30_000 {
                return ok;
            }
        }
        let ok = is_team_admin(&self.d.db, caller).await.unwrap_or(false);
        self.st(|s| s.admin.insert(key, (now, ok)));
        ok
    }

    /// What's waiting to send and what couldn't be saved here, by type: recounted only when the log or the acks move.
    async fn counts(&self, me: Option<&str>) -> Result<CountsCache, DbError> {
        let c = self.d.db.client().await?;
        let k = store::query_one(
            &c,
            "select (select max(seq) from climbos_sync.changes)::text as seq, (select max(hlc) from climbos_sync.acks) as ack,
                    (select count(*)::int from climbos_sync.failed) as failed, (select max(at) from climbos_sync.failed)::text as fat,
                    (select count(*)::int from climbos_sync.conflicts where resolved_at is null) as conflicts, (select max(coalesce(resolved_at, at)) from climbos_sync.conflicts)::text as cat",
            &[],
        )
        .await?
        .unwrap_or_default();
        let ack = store::text(&k, "ack");
        let failed_n = store::int(&k, "failed");
        let conflicts_n = store::int(&k, "conflicts");
        let key = format!(
            "{}|{}|{}|{}|{}|{}|{}",
            me.unwrap_or("null"),
            store::text(&k, "seq").unwrap_or_default(),
            ack.clone().unwrap_or_default(),
            failed_n,
            store::text(&k, "fat").unwrap_or_default(),
            conflicts_n,
            store::text(&k, "cat").unwrap_or_default()
        );
        if let Some(hit) = self.st(|s| s.counts.clone().filter(|c| c.key == key)) {
            return Ok(hit);
        }
        let send: Vec<(String, i64)> = match me {
            Some(me) => store::query(&c, "select tbl, count(*)::int as n from climbos_sync.changes where origin = $1 and hlc > coalesce($2, '') group by tbl", &[p(me), ack])
                .await?
                .iter()
                .map(|r| (store::text(r, "tbl").unwrap_or_default(), store::int(r, "n")))
                .collect(),
            None => Vec::new(),
        };
        let failed_rows = if failed_n > 0 {
            store::query(&c, "select tbl, count(*)::int as n, (extract(epoch from min(at)) * 1000)::bigint::text as since from climbos_sync.failed group by tbl", &[]).await?
        } else {
            Vec::new()
        };
        let conflict_rows = if conflicts_n > 0 {
            store::query(&c, "select tbl, count(*)::int as n from climbos_sync.conflicts where resolved_at is null group by tbl", &[]).await?
        } else {
            Vec::new()
        };
        let cache = CountsCache {
            key,
            conflicts: counts_by_type(&conflict_rows.iter().map(|r| (store::text(r, "tbl").unwrap_or_default(), store::int(r, "n"))).collect::<Vec<_>>()),
            send: counts_by_type(&send),
            failed: counts_by_type(&failed_rows.iter().map(|r| (store::text(r, "tbl").unwrap_or_default(), store::int(r, "n"))).collect::<Vec<_>>()),
            failed_since: failed_rows.iter().filter_map(|r| ms(r, "since")).min(),
        };
        self.st(|s| s.counts = Some(cache.clone()));
        Ok(cache)
    }

    async fn macs(&self, me: Option<&str>, admin: bool, now: u64) -> Result<Vec<MacStatus>, DbError> {
        let nearby: HashSet<String> = (self.d.nearby)().into_iter().collect();
        let c = self.d.db.client().await?;
        let rows = store::query(
            &c,
            "select d.device_id, d.name, d.is_sender, (extract(epoch from d.added_at) * 1000)::bigint::text as added,
                    (extract(epoch from d.last_seen_at) * 1000)::bigint::text as seen,
                    (extract(epoch from s.at) * 1000)::bigint::text as lan,
                    (extract(epoch from a.at) * 1000)::bigint::text as ack,
                    d.app_version, d.sync_report, (extract(epoch from d.paused_until) * 1000)::bigint::text as paused_until, d.paused_by,
                    d.kind, (extract(epoch from d.sending_since) * 1000)::bigint::text as sending_since
               from climbos_team.devices d
               left join climbos_sync.seen s on s.device_id = d.device_id
               left join climbos_sync.acks a on a.peer = d.device_id
              order by d.added_at",
            &[],
        )
        .await?;
        let paused_here = self.paused();
        let pause_here = self.pause_state();
        let holder = (self.d.lease_holder)();
        let sending_here = (self.d.sending_here)();
        Ok(rows
            .iter()
            .map(|d| {
                let id = store::text(d, "device_id").unwrap_or_default();
                let this_mac = Some(id.as_str()) == me;
                let lan = ms(d, "lan").unwrap_or(0).max(ms(d, "ack").unwrap_or(0));
                let lan = if lan > 0 { Some(lan) } else { None };
                let seen = ms(d, "seen");
                let near = nearby.contains(&id);
                let (last_contact_at, via) = if this_mac {
                    (Some(now), Some("this_mac"))
                } else if near {
                    (Some(now), Some("network"))
                } else if lan.is_some() && (seen.is_none() || lan >= seen) {
                    (lan, Some("network"))
                } else {
                    (seen, seen.map(|_| "cloud"))
                };
                let paused_until = ms(d, "paused_until");
                let mut paused = paused_until.filter(|u| *u > now).map(|u| MacPause { until: Some(u), by_name: store::text(d, "paused_by") });
                if this_mac && paused_here {
                    if let Some(p) = &pause_here {
                        paused = Some(MacPause { until: p.until, by_name: p.by_name.clone() });
                    }
                }
                // Who sends: this Mac knows its own lease, and the relay's holder when it asks (the sending Mac and the
                // cloud device ask); otherwise the device's own record, trusted while it was heard from recently.
                let sending = if this_mac {
                    sending_here
                } else if let Some(h) = holder.as_deref() {
                    h == id
                } else {
                    ms(d, "sending_since").is_some() && last_contact_at.is_some_and(|t| now.saturating_sub(t) < SENDING_FRESH_MS)
                };
                MacStatus {
                    device_id: id.clone(),
                    name: store::text(d, "name").unwrap_or_default(),
                    kind: store::text(d, "kind").unwrap_or_else(|| "mac".into()),
                    this_mac,
                    is_sender: d.get("is_sender").and_then(Value::as_bool).unwrap_or(false),
                    sending,
                    nearby: near,
                    last_contact_at,
                    via: via.map(str::to_string),
                    version: if this_mac { Some(self.d.version.clone()) } else { store::text(d, "app_version") },
                    paused,
                    // Other Macs' diagnostics: Owners and Admins only (owner rule).
                    report: if admin { Some(if this_mac { None } else { d.get("sync_report").cloned().filter(|v| !v.is_null()) }) } else { None },
                    added_at: ms(d, "added"),
                }
            })
            .collect())
    }

    async fn transfers(&self, now: u64) -> Result<Vec<Transfer>, DbError> {
        let mut out = Vec::new();
        let cloud = (self.d.cloud)();
        if let Some(t) = cloud.as_ref().and_then(|c| c.transfer.clone()) {
            if t.done + t.total.unwrap_or(0) > 0 {
                let latency = cloud.as_ref().and_then(|c| c.last_latency_ms);
                let types = counts_by_type(&t.by_type.iter().map(|(k, v)| (k.clone(), *v as i64)).collect::<Vec<_>>());
                let send = t.direction == "send";
                out.push(Transfer {
                    id: format!("sync_{}", t.direction),
                    kind: if send { "sync_send" } else { "sync_receive" }.into(),
                    label: if send { "Sending your changes" } else { "Receiving teammates' changes" }.into(),
                    done: t.done as f64,
                    total: t.total.map(|x| x as f64),
                    unit: "changes".into(),
                    started_at: t.started_at,
                    detail: if types.is_empty() { None } else { Some(format!("{} {}", if send { "Sending" } else { "Receiving" }, counts_sentence(&types, 3))) },
                    slow: latency.filter(|l| *l > 2000).map(|l| format!("The climbOS cloud is answering slowly ({:.1} s a batch). It carries on by itself.", l as f64 / 1000.0)),
                });
            }
        }
        if self.flags().await?.directory_jobs {
            let c = self.d.db.client().await?;
            let rows = store::query(
                &c,
                "select id::text, kind, status, progress, (extract(epoch from started_at) * 1000)::bigint::text as started, (extract(epoch from created_at) * 1000)::bigint::text as created
                   from public.directory_jobs where status in ('queued', 'running') order by created_at limit 5",
                &[],
            )
            .await?;
            for j in &rows {
                let prog = j.get("progress").cloned().unwrap_or(Value::Null);
                let pct = prog.get("percent").and_then(Value::as_f64);
                let s = |k: &str| prog.get(k).and_then(Value::as_str).map(str::to_string);
                out.push(Transfer {
                    id: format!("directory_{}", store::text(j, "id").unwrap_or_default()),
                    kind: "directory".into(),
                    label: directory_job_label(&store::text(j, "kind").unwrap_or_default()).into(),
                    done: pct.unwrap_or(0.0),
                    total: pct.map(|_| 100.0),
                    unit: "percent".into(),
                    started_at: ms(j, "started").or_else(|| ms(j, "created")).unwrap_or(now),
                    detail: if store::text(j, "status").as_deref() == Some("queued") { Some("Waiting to start".into()) } else { s("detail").or_else(|| s("stage")) },
                    // The AI clean-up says why its model work waits (the Mac in use, battery, memory).
                    slow: s("paused").map(|p| format!("Paused: {p}")).or_else(|| s("slow")),
                });
            }
        }
        Ok(out)
    }

    /// Everything the icon and the popup show. `admin`: the caller is an Owner or Admin.
    pub async fn snapshot(&self, admin: bool) -> Result<SyncCenterStatus, DbError> {
        let now = self.now();
        let me = (self.d.device_id)();
        let cloud = (self.d.cloud)();
        let controller = (self.d.controller)();
        let counts = self.counts(me.as_deref()).await?;
        let macs = self.macs(me.as_deref(), admin, now).await?;
        let transfers = self.transfers(now).await?;
        let nearby = (self.d.nearby)().len();
        let send_total: i64 = counts.send.iter().map(|t| t.count).sum();
        let failed_total: i64 = counts.failed.iter().map(|t| t.count).sum();
        let receiving = cloud.as_ref().and_then(|c| c.transfer.clone()).filter(|t| t.direction == "receive");
        let relay_error = cloud.as_ref().and_then(|c| c.last_error.clone());
        let relay_status = cloud.as_ref().and_then(|c| c.last_status);
        let relay_last_ok = cloud.as_ref().and_then(|c| c.last_ok);
        let state = overall_state(&StateFacts {
            in_team: me.is_some(),
            paused: self.paused(),
            controller: &controller,
            failed: failed_total,
            waiting: send_total,
            relay_last_ok,
            relay_error: relay_error.as_deref(),
            relay_status,
            nearby,
            transferring: transfers.iter().any(|t| t.kind == "sync_send" || t.kind == "sync_receive"),
        });
        let relay_words = plain_sync_error(relay_error.as_deref(), relay_status);
        let (last_synced, last_net, first_error) = self.st(|s| (s.last_synced_at, s.last_network_pull_at, s.errors.first().map(|e| (e.message.clone(), e.at))));
        let lease_holder = (self.d.lease_holder)().and_then(|id| macs.iter().find(|m| m.device_id == id).map(|m| m.name.clone()));
        let last_checked = relay_last_ok.unwrap_or(0).max(last_net.unwrap_or(0));
        let mut status = SyncCenterStatus {
            at: now,
            state,
            this_mac: ThisMac { device_id: me.clone(), name: self.d.device_name.clone(), version: self.d.version.clone(), is_sender: (self.d.is_sender)(), sending_here: (self.d.sending_here)(), lease_holder },
            last_synced_at: last_synced.or(relay_last_ok),
            send: Counts { total: send_total, by_type: counts.send.clone() },
            receive: Receive {
                in_progress: receiving.as_ref().map(|r| r.done).unwrap_or(0),
                by_type: receiving.map(|r| counts_by_type(&r.by_type.iter().map(|(k, v)| (k.clone(), *v as i64)).collect::<Vec<_>>())).unwrap_or_default(),
                last_checked_at: if last_checked > 0 { Some(last_checked) } else { None },
                last_applied_at: last_arrival(),
            },
            failed: Counts { total: failed_total, by_type: counts.failed.clone() },
            conflicts: Counts { total: counts.conflicts.iter().map(|t| t.count).sum(), by_type: counts.conflicts.clone() },
            relay: RelayStatus {
                reachable: cloud.as_ref().and_then(|c| if c.last_error.is_some() { Some(false) } else { c.last_ok.map(|_| true) }),
                last_ok: relay_last_ok,
                latency_ms: cloud.as_ref().and_then(|c| c.last_latency_ms),
                error: relay_words.clone(),
                host: host_of(&(self.d.relay_url)()),
            },
            network: Network { on: (self.d.network_on)(), nearby },
            macs,
            transfers,
            paused: self.pause_state(),
            problem: None,
            last_error: if relay_error.is_some() {
                Some(LastError { message: relay_words.unwrap_or_default(), at: cloud.as_ref().and_then(|c| c.last_error_at).unwrap_or(now) })
            } else {
                first_error.map(|(m, at)| LastError { message: plain_sync_error(Some(&m), None).unwrap_or_default(), at })
            },
            backup: None,
            shared_work: None,
            can: Can { see_diagnostics: admin, pause_others: admin, pause_shared_work: false },
        };
        status.problem = self.problems(&status, &controller, counts.failed_since, cloud.as_ref()).into_iter().next();
        Ok(status)
    }

    /// The problems right now, most pressing first, each with when it started.
    pub fn problems(&self, s: &SyncCenterStatus, controller: &SyncState, failed_since: Option<u64>, cloud: Option<&RelayFacts>) -> Vec<Problem> {
        let mut out = Vec::new();
        let now = s.at;
        if matches!(s.state, SyncOverall::Paused | SyncOverall::Local) {
            return out;
        }
        if matches!(controller, SyncState::SignedOut) {
            out.push(Problem { key: "signed_out".into(), since: now, title: "Sign in again to keep syncing".into(), message: "Your changes stay on this Mac until you do.".into(), action: "Open climbOS and sign in.".into() });
        }
        if s.failed.total > 0 {
            out.push(Problem {
                key: "failed_items".into(),
                since: failed_since.unwrap_or(now),
                title: format!("{} {} from teammates couldn't be saved on this Mac", grouped(s.failed.total), if s.failed.total == 1 { "change" } else { "changes" }),
                message: format!("{} are waiting.", counts_sentence(&s.failed.by_type, 3)),
                action: "Open the sync status in the top bar and press Retry.".into(),
            });
        }
        if let Some(c) = cloud.filter(|c| c.last_error.is_some()) {
            if s.network.nearby == 0 && matches!(s.state, SyncOverall::Offline | SyncOverall::Failed) {
                let refused = relay_refused(c.last_status);
                out.push(Problem {
                    key: if refused { "relay_refused" } else { "offline" }.into(),
                    since: c.last_error_at.unwrap_or(now),
                    title: if refused { "The climbOS cloud isn't accepting this Mac" } else { "climbOS can't sync from this Mac" }.into(),
                    message: s.relay.error.clone().unwrap_or_default(),
                    action: if s.send.total > 0 { format!("{} {} saved here until then.", grouped(s.send.total), if s.send.total == 1 { "change is" } else { "changes are" }) } else { String::new() },
                });
            }
        }
        for m in &s.macs {
            if m.this_mac || m.paused.is_some() {
                continue;
            }
            let Some(last) = m.last_contact_at.or(m.added_at) else { continue };
            if now.saturating_sub(last) < AWAY_AFTER_MS {
                continue;
            }
            let days = (now - last) / (24 * 3_600_000);
            out.push(Problem {
                key: format!("mac_away:{}", m.device_id),
                since: last + AWAY_AFTER_MS,
                title: format!("{} hasn't synced for {days} days", m.name),
                message: "Work done there hasn't reached the team, and it isn't getting the team's changes.".into(),
                action: "Ask its person to open climbOS on it, or remove it in Admin › Devices.".into(),
            });
        }
        out
    }

    pub async fn status(&self, caller: &Caller) -> Result<SyncCenterStatus, DbError> {
        self.snapshot(self.is_admin(caller).await).await
    }

    // ------------------------------------------------------------ item lists

    /// One page of the records behind a count: what's waiting to send, or what couldn't be saved here.
    pub async fn items(&self, caller: &Caller, list: &str, ty: &str, cursor: Option<&str>) -> Result<Value, DbError> {
        let me = (self.d.device_id)();
        let flags = self.flags().await?;
        let c = self.d.db.client().await?;
        let names: HashMap<String, String> = store::query(&c, "select device_id, name from climbos_team.devices", &[]).await?.iter().map(|r| (store::text(r, "device_id").unwrap_or_default(), store::text(r, "name").unwrap_or_default())).collect();
        // Records from workspaces the caller isn't in show without their name.
        let mine: Option<HashSet<String>> = if flags.members {
            Some(store::query(&c, "select workspace_id::text as id from public.workspace_members where user_id::text = $1", &[p(caller.sub().unwrap_or(""))]).await?.iter().filter_map(|r| store::text(r, "id")).collect())
        } else {
            None
        };
        let label_sql = "coalesce(c.row->>'name', c.row->>'title', c.row->>'subject', c.row->>'full_name', c.row->>'domain', c.row->>'email', c.row->>'label', c.row->>'body')";
        let person_sql = if flags.profiles {
            "(select coalesce(nullif(p.full_name, ''), p.email) from public.profiles p where p.id::text = coalesce(c.row->>'updated_by', c.row->>'created_by', c.row->>'author_id', c.row->>'owner_id', c.row->>'user_id'))"
        } else {
            "null::text"
        };
        let rows = if list == "send" {
            let Some(me) = me.as_deref() else { return Ok(json!({ "items": [], "next": null })) };
            let ack = store::query_one(&c, "select max(hlc) as ack from climbos_sync.acks", &[]).await?.and_then(|r| store::text(&r, "ack")).unwrap_or_default();
            store::query(
                &c,
                &format!(
                    "select c.origin, c.hlc, c.tbl, c.op, left({label_sql}, 200) as label, c.row->>'workspace_id' as ws, {person_sql} as person
                       from climbos_sync.changes c
                      where c.origin = $1 and c.hlc > $2 and c.tbl = $3 and ($4::text is null or c.hlc < $4)
                      order by c.hlc desc limit {}",
                    ITEMS_PAGE + 1
                ),
                &[p(me), p(ack), p(ty), cursor.map(str::to_string)],
            )
            .await?
        } else {
            store::query(
                &c,
                &format!(
                    "select f.origin, f.hlc, f.tbl, coalesce(c.op, 'upsert') as op, left({label_sql}, 200) as label, c.row->>'workspace_id' as ws, {person_sql} as person, f.error
                       from climbos_sync.failed f
                       left join climbos_sync.changes c on c.origin = f.origin and c.hlc = f.hlc
                      where f.tbl = $1 and ($2::text is null or f.hlc < $2)
                      order by f.hlc desc limit {}",
                    ITEMS_PAGE + 1
                ),
                &[p(ty), cursor.map(str::to_string)],
            )
            .await?
        };
        let page: Vec<&Row> = rows.iter().take(ITEMS_PAGE).collect();
        let items: Vec<Value> = page
            .iter()
            .map(|r| {
                let ws = store::text(r, "ws");
                let hidden = matches!((&mine, &ws), (Some(m), Some(w)) if !m.contains(w));
                let op = store::text(r, "op").unwrap_or_else(|| "upsert".into());
                let origin = store::text(r, "origin").unwrap_or_default();
                let hlc = store::text(r, "hlc").unwrap_or_default();
                let mut item = json!({
                    "origin": origin,
                    "hlc": hlc,
                    "type": store::text(r, "tbl"),
                    "op": op,
                    "label": if hidden || op == "delete" { Value::Null } else { store::text(r, "label").map(Value::String).unwrap_or(Value::Null) },
                    "changedAt": hlc.split('-').next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0),
                    "byPerson": if hidden { Value::Null } else { store::text(r, "person").map(Value::String).unwrap_or(Value::Null) },
                    "byMac": if Some(origin.as_str()) == me.as_deref() { self.d.device_name.clone() } else { names.get(&origin).cloned().unwrap_or_else(|| "A Mac no longer in the team".into()) },
                });
                if r.contains_key("error") {
                    let err = store::text(r, "error").unwrap_or_default();
                    item["reason"] = json!(plain_apply_error(&err));
                    item["technical"] = json!(err.chars().take(300).collect::<String>());
                }
                item
            })
            .collect();
        let next = if rows.len() > ITEMS_PAGE { page.last().and_then(|r| store::text(r, "hlc")) } else { None };
        Ok(json!({ "items": items, "next": next }))
    }

    /// One page of edits that lost to a teammate's edit of the same field made at the same time (G44), for one type.
    pub async fn conflicts(&self, caller: &Caller, ty: &str, cursor: Option<&str>) -> Result<Value, DbError> {
        let me = (self.d.device_id)();
        let flags = self.flags().await?;
        let c = self.d.db.client().await?;
        let names: HashMap<String, String> = store::query(&c, "select device_id, name from climbos_team.devices", &[]).await?.iter().map(|r| (store::text(r, "device_id").unwrap_or_default(), store::text(r, "name").unwrap_or_default())).collect();
        let mine: Option<HashSet<String>> = if flags.members {
            Some(store::query(&c, "select workspace_id::text as id from public.workspace_members where user_id::text = $1", &[p(caller.sub().unwrap_or(""))]).await?.iter().filter_map(|r| store::text(r, "id")).collect())
        } else {
            None
        };
        let rows = store::query(
            &c,
            &format!(
                "select k.id::text, k.col, k.kept, k.lost, k.kept_hlc, k.lost_hlc, k.side, (extract(epoch from k.at) * 1000)::bigint::text as at,
                        left(coalesce(x.row->>'name', x.row->>'title', x.row->>'subject', x.row->>'full_name', x.row->>'domain', x.row->>'email', x.row->>'label'), 200) as label,
                        x.row->>'workspace_id' as ws
                   from climbos_sync.conflicts k
                   left join lateral (select c.row from climbos_sync.changes c where c.tbl = k.tbl and c.pk = k.pk and c.row is not null order by c.hlc desc limit 1) x on true
                  where k.resolved_at is null and k.tbl = $1 and ($2::bigint is null or k.id < $2::bigint)
                  order by k.id desc limit {}",
                ITEMS_PAGE + 1
            ),
            &[p(ty), cursor.map(str::to_string)],
        )
        .await?;
        let page: Vec<&Row> = rows.iter().take(ITEMS_PAGE).collect();
        let mac = |hlc: &str| {
            let o = store::origin_of(hlc);
            if Some(o) == me.as_deref() {
                self.d.device_name.clone()
            } else {
                names.get(o).cloned().unwrap_or_else(|| "A Mac no longer in the team".into())
            }
        };
        let items: Vec<Value> = page
            .iter()
            .map(|r| {
                let hidden = matches!((&mine, store::text(r, "ws")), (Some(m), Some(w)) if !m.contains(&w));
                let side = store::text(r, "side").unwrap_or_default();
                let (kept_hlc, lost_hlc) = (store::text(r, "kept_hlc").unwrap_or_default(), store::text(r, "lost_hlc").unwrap_or_default());
                json!({
                    "id": store::text(r, "id"),
                    "type": ty,
                    "field": field_label(&store::text(r, "col").unwrap_or_default()),
                    "label": if hidden { Value::Null } else { store::text(r, "label").map(Value::String).unwrap_or(Value::Null) },
                    "kept": if hidden { Value::Null } else { json!(value_preview(r.get("kept"))) },
                    "lost": if hidden { Value::Null } else { json!(value_preview(r.get("lost"))) },
                    "keptBy": mac(&kept_hlc),
                    "lostBy": mac(&lost_hlc),
                    "side": side,
                    "at": ms(r, "at").unwrap_or(0),
                    "canRestore": !hidden,
                })
            })
            .collect();
        let next = if rows.len() > ITEMS_PAGE { page.last().and_then(|r| store::text(r, "id")) } else { None };
        Ok(json!({ "items": items, "next": next }))
    }

    /// Settles a conflict: `restore` puts the value that lost back (an ordinary edit here, so it syncs and wins
    /// everywhere); `keep` keeps what the record has now. `all` with `keep` settles every open conflict.
    pub async fn resolve_conflict(&self, caller: &Caller, id: Option<&str>, restore: bool) -> Result<Answer, DbError> {
        let c = self.d.db.client().await?;
        let Some(id) = id else {
            if restore {
                return Ok(message(400, "Say which edit to put back."));
            }
            let n = store::execute(&c, "update climbos_sync.conflicts set resolved_at = now() where resolved_at is null", &[]).await?;
            self.st(|s| s.counts = None);
            return Ok((200, json!({ "ok": true, "settled": n })));
        };
        let Some(k) = store::query_one(
            &c,
            "select k.tbl, k.pk, k.col, k.lost,
                    (select x.row->>'workspace_id' from climbos_sync.changes x where x.tbl = k.tbl and x.pk = k.pk and x.row is not null order by x.hlc desc limit 1) as ws
               from climbos_sync.conflicts k where k.id = $1::bigint and k.resolved_at is null",
            &[p(id)],
        )
        .await?
        else {
            return Ok(message(404, "That edit was already settled."));
        };
        if restore {
            let flags = self.flags().await?;
            if let (true, Some(ws)) = (flags.members, store::text(&k, "ws")) {
                let member = store::query_one(&c, "select 1 as x from public.workspace_members where user_id::text = $1 and workspace_id::text = $2", &[p(caller.sub().unwrap_or("")), p(ws)]).await?.is_some();
                if !member {
                    return Ok(message(403, "This record is in a workspace you're not in."));
                }
            }
            let tbl = store::text(&k, "tbl").unwrap_or_default();
            let found = store::set_field(&c, &tbl, k.get("pk").unwrap_or(&Value::Null), &store::text(&k, "col").unwrap_or_default(), k.get("lost").unwrap_or(&Value::Null)).await?;
            if !found {
                store::execute(&c, "update climbos_sync.conflicts set resolved_at = now() where id = $1::bigint", &[p(id)]).await?;
                self.st(|s| s.counts = None);
                return Ok(message(409, "That record is gone, so there's nothing to put back."));
            }
            (self.d.retry_now)();
        }
        store::execute(&c, "update climbos_sync.conflicts set resolved_at = now() where id = $1::bigint", &[p(id)]).await?;
        self.st(|s| s.counts = None);
        Ok((200, json!({ "ok": true })))
    }

    /// Retry for changes that couldn't be saved here: one (origin and HLC) or all of them. Then syncs.
    pub async fn retry_failed(&self, keys: Option<Vec<(String, String)>>) -> Result<Value, DbError> {
        let c = self.d.db.client().await?;
        let out = store::retry_failed(&c, keys.as_deref()).await?;
        self.st(|s| s.counts = None);
        (self.d.retry_now)();
        Ok(serde_json::to_value(out).unwrap_or_default())
    }

    // ------------------------------------------------------------ pausing

    /// Pauses sync on this Mac, or (Owners and Admins) on another Mac.
    pub async fn pause(&self, caller: &Caller, choice: PauseChoice, device_id: Option<&str>) -> Result<Answer, DbError> {
        let me = (self.d.device_id)();
        let now = self.now();
        if let Some(id) = device_id.filter(|id| Some(*id) != me.as_deref()) {
            if !self.is_admin(caller).await {
                return Ok(message(403, "Only Owners and Admins can pause another Mac."));
            }
            // A paused Mac can't hear a resume, so another Mac's pause always ends by itself.
            if choice == PauseChoice::UntilResumed {
                return Ok(message(400, "Another Mac's pause needs an end time: 1 hour or until tomorrow."));
            }
            let until = pause_end(choice, now).unwrap_or(now);
            let name = self.person_name(caller).await?;
            let c = self.d.db.client().await?;
            let r = store::query(&c, "update climbos_team.devices set paused_until = to_timestamp($2::double precision / 1000), paused_by = $3 where device_id = $1 returning device_id", &[p(id), p(until.to_string()), name]).await?;
            if r.is_empty() {
                return Ok(message(404, "That Mac isn't in the team any more."));
            }
            (self.d.retry_now)();
            return Ok((200, json!({ "ok": true, "until": until })));
        }
        let until = pause_end(choice, now);
        self.st(|s| s.own_pause = Some(until));
        self.save_setting(SETTING_PAUSE, &json!({ "until": until }).to_string()).await?;
        Ok((200, json!({ "ok": true, "until": until })))
    }

    pub async fn resume(&self, caller: &Caller, device_id: Option<&str>) -> Result<Answer, DbError> {
        let me = (self.d.device_id)();
        let admin = self.is_admin(caller).await;
        let c = self.d.db.client().await?;
        if let Some(id) = device_id.filter(|id| Some(*id) != me.as_deref()) {
            if !admin {
                return Ok(message(403, "Only Owners and Admins can resume another Mac."));
            }
            store::execute(&c, "update climbos_team.devices set paused_until = null, paused_by = null where device_id = $1", &[p(id)]).await?;
            (self.d.retry_now)();
            return Ok((200, json!({ "ok": true })));
        }
        let remote = self.st(|s| s.remote_pause.clone());
        if pause_active(remote.as_ref().map(|r| r.0), self.now()) {
            if !admin {
                let by = remote.and_then(|r| r.1).unwrap_or_else(|| "An Owner or Admin".into());
                return Ok(message(403, &format!("{by} paused sync on this Mac. It resumes by itself at the time shown.")));
            }
            store::execute(&c, "update climbos_team.devices set paused_until = null, paused_by = null where device_id = $1", std::slice::from_ref(&me)).await?;
            self.st(|s| s.remote_pause = None);
        }
        self.st(|s| s.own_pause = None);
        store::execute(&c, "delete from climbos_local.settings where key = $1", &[p(SETTING_PAUSE)]).await?;
        (self.d.retry_now)();
        Ok((200, json!({ "ok": true })))
    }

    async fn person_name(&self, caller: &Caller) -> Result<Option<String>, DbError> {
        if !self.flags().await?.profiles {
            return Ok(None);
        }
        let c = self.d.db.client().await?;
        Ok(store::query_one(&c, "select coalesce(nullif(full_name, ''), split_part(email, '@', 1)) as name from public.profiles where id::text = $1", &[p(caller.sub().unwrap_or(""))]).await?.and_then(|r| store::text(&r, "name")))
    }

    async fn save_setting(&self, key: &str, value: &str) -> Result<(), DbError> {
        let c = self.d.db.client().await?;
        store::execute(&c, "insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", &[p(key), p(value)]).await?;
        Ok(())
    }

    // ------------------------------------------------------------ diagnostics

    pub async fn diagnostics(&self, caller: &Caller) -> Result<String, DbError> {
        let status = self.status(caller).await?;
        let c = self.d.db.client().await?;
        let failed = store::query(&c, "select (extract(epoch from at) * 1000)::bigint::text as at, error from climbos_sync.failed order by at desc limit 5", &[]).await?;
        let mut errors: Vec<RecentError> = self.st(|s| s.errors.iter().map(|e| RecentError { at: e.at, source: e.source.clone(), message: e.message.clone() }).collect());
        errors.extend(failed.iter().map(|f| RecentError { at: ms(f, "at").unwrap_or(0), source: "save".into(), message: store::text(f, "error").unwrap_or_default() }));
        errors.sort_by_key(|e| std::cmp::Reverse(e.at));
        Ok(diagnostics_report(&status, &errors, &self.d.platform))
    }

    // ------------------------------------------------------------ heartbeat and alerts (once a minute)

    /// One pass: publishes this Mac's heartbeat when due, ends an expired pause, and applies the 15-minute alert rule.
    pub async fn tick(&self) {
        if self.ticking.swap(true, Ordering::SeqCst) {
            return;
        }
        let r: Result<(), DbError> = async {
            self.read_remote_pause().await?;
            let now = self.now();
            let expired = self.st(|s| s.own_pause.is_some_and(|o| !pause_active(Some(o), now)));
            if expired {
                self.st(|s| s.own_pause = None);
                let c = self.d.db.client().await?;
                store::execute(&c, "delete from climbos_local.settings where key = $1", &[p(SETTING_PAUSE)]).await?;
                (self.d.retry_now)();
            }
            let s = self.snapshot(false).await?;
            self.heartbeat(&s).await?;
            self.alerts(&s).await
        }
        .await;
        if let Err(e) = r {
            (self.d.log)(&format!("sync center check failed: {e}"));
        }
        self.ticking.store(false, Ordering::SeqCst);
    }

    async fn heartbeat(&self, s: &SyncCenterStatus) -> Result<(), DbError> {
        let Some(me) = s.this_mac.device_id.clone() else { return Ok(()) };
        let now = s.at;
        let due = self.st(|st| match st.last_heartbeat {
            None => true,
            Some((at, state)) => now - at >= HEARTBEAT_MS || (state != s.state && now - at >= HEARTBEAT_MIN_MS),
        });
        if !due {
            return Ok(());
        }
        let report = MacReport { state: s.state, waiting_to_send: s.send.total, failed: s.failed.total, relay_ok: s.relay.reachable, latency_ms: s.relay.latency_ms, last_error: s.last_error.as_ref().map(|e| e.message.clone()), at: now };
        let c = self.d.db.client().await?;
        store::execute(
            &c,
            "update climbos_team.devices set last_seen_at = to_timestamp($2::double precision / 1000), app_version = $3, sync_report = $4::jsonb where device_id = $1",
            &[p(me), p(now.to_string()), p(&self.d.version), p(serde_json::to_string(&report).unwrap_or_default())],
        )
        .await?;
        self.st(|st| st.last_heartbeat = Some((now, s.state)));
        Ok(())
    }

    async fn alerts(&self, s: &SyncCenterStatus) -> Result<(), DbError> {
        let Some(uid) = (self.d.user_id)() else { return Ok(()) };
        let c = self.d.db.client().await?;
        let saved = store::query_one(&c, "select value from climbos_local.settings where key = $1", &[p(SETTING_ALERTS)]).await?.and_then(|r| store::text(&r, "value"));
        let ledger: AlertLedger = saved.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default();
        let failed_since = if s.failed.total > 0 { Some(self.counts(s.this_mac.device_id.as_deref()).await?.failed_since.unwrap_or(s.at)) } else { None };
        let cloud = (self.d.cloud)();
        let (next, send) = step_alerts(&ledger, &self.problems(s, &(self.d.controller)(), failed_since, cloud.as_ref()), s.at, ALERT_AFTER_MS);
        // Saved first: a notice that fails to show is never repeated every minute.
        if next != ledger {
            self.save_setting(SETTING_ALERTS, &serde_json::to_string(&next).unwrap_or_default()).await?;
        }
        if send.is_empty() {
            return Ok(());
        }
        let ws = self.alert_workspace(&uid).await?;
        let link = ws.as_ref().map(|(_, slug)| format!("/app/{slug}#sync")).unwrap_or_else(|| "/app#sync".into());
        let notifications = self.flags().await?.notifications;
        for a in send {
            if let (Some((id, _)), true) = (&ws, notifications) {
                store::execute(
                    &c,
                    "insert into public.notifications (workspace_id, user_id, kind, title, body, link) values ($1, $2, $3, $4, $5, $6)",
                    &[p(id), p(&uid), p(if a.kind == "problem" { "sync_problem" } else { "sync_resolved" }), p(&a.title), p(&a.body), p(&link)],
                )
                .await?;
            }
            if let Some(n) = &self.d.notify {
                n(a.title.clone(), a.body.clone(), link.clone()).await;
            }
        }
        Ok(())
    }

    /// The workspace the person last opened (else their first): the bell is per workspace.
    async fn alert_workspace(&self, uid: &str) -> Result<Option<(String, String)>, DbError> {
        let flags = self.flags().await?;
        if !flags.members {
            return Ok(None);
        }
        let c = self.d.db.client().await?;
        let last = if flags.profiles { "(select last_workspace_id from public.profiles where id::text = $1)" } else { "null" };
        let r = store::query_one(
            &c,
            &format!(
                "select w.id::text, w.slug from public.workspace_members m join public.workspaces w on w.id = m.workspace_id
                  where m.user_id::text = $1
                  order by (w.id = {last}) desc nulls last, m.created_at
                  limit 1"
            ),
            &[p(uid)],
        )
        .await?;
        Ok(r.map(|r| (store::text(&r, "id").unwrap_or_default(), store::text(&r, "slug").unwrap_or_default())))
    }
}

/// True when `caller` is the team's Owner or an Admin (`public.is_team_admin()` as them, under RLS).
pub async fn is_team_admin(db: &Service, caller: &Caller) -> Result<bool, DbError> {
    if !caller.signed_in() {
        return Ok(false);
    }
    let c = db.client().await?;
    store::in_tx(&c, async {
        as_role(&c, Role::Authenticated, Some(&caller.claims)).await?;
        Ok(store::query_one(&c, "select public.is_team_admin() as ok", &[]).await?.and_then(|r| r.get("ok").and_then(Value::as_bool)).unwrap_or(false))
    })
    .await
}

// ---------------------------------------------------------------- the endpoints

const PATHS: [&str; 10] = ["/__climbos/sync/status", "/__climbos/sync/items", "/__climbos/sync/conflicts", "/__climbos/sync/conflict", "/__climbos/sync/now", "/__climbos/sync/retry-failed", "/__climbos/sync/pause", "/__climbos/sync/resume", "/__climbos/sync/diagnostics", "/__climbos/sync/shared-work/pause"];

/// A column name for people: "job_title" → "Job title".
fn field_label(col: &str) -> String {
    let s = col.replace('_', " ");
    let mut cs = s.chars();
    match cs.next() {
        Some(f) => f.to_uppercase().collect::<String>() + cs.as_str(),
        None => String::new(),
    }
}

/// A stored value as a short line: "empty" for nothing, text as it is, anything else as compact JSON.
fn value_preview(v: Option<&Value>) -> String {
    let s = match v {
        None | Some(Value::Null) => return "empty".into(),
        Some(Value::String(s)) if s.is_empty() => return "empty".into(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    };
    if s.chars().count() > 140 {
        format!("{}…", s.chars().take(139).collect::<String>())
    } else {
        s
    }
}

pub fn handles(path: &str) -> bool {
    PATHS.contains(&path)
}

/// The sync center's `/__climbos/sync/…` endpoints. None: not one of them.
pub async fn api(center: Option<&SyncCenter>, method: &str, path: &str, body: &Value, caller: &Caller) -> Option<Answer> {
    if !handles(path) {
        return None;
    }
    if !caller.signed_in() {
        return Some(message(401, "Sign in first."));
    }
    let Some(center) = center else { return Some(message(503, "climbOS is still starting. Try again in a moment.")) };
    let str_of = |k: &str| body.get(k).and_then(Value::as_str).filter(|s| s.len() <= 200).map(str::to_string);
    let db = |r: Result<Answer, DbError>| r.unwrap_or_else(|e| message(500, &e.message));
    if path == "/__climbos/sync/status" {
        return Some(db(center.status(caller).await.map(|s| (200, serde_json::to_value(s).unwrap_or_default()))));
    }
    if method != "POST" {
        return Some(message(405, "Use POST."));
    }
    Some(match path {
        "/__climbos/sync/items" => {
            let list = match body.get("list").and_then(Value::as_str) {
                Some("failed") => Some("failed"),
                Some("send") => Some("send"),
                _ => None,
            };
            match (list, str_of("type")) {
                (Some(list), Some(ty)) => db(center.items(caller, list, &ty, str_of("cursor").as_deref()).await.map(|v| (200, v))),
                _ => message(400, "Say which list and which type."),
            }
        }
        "/__climbos/sync/conflicts" => match str_of("type") {
            Some(ty) => db(center.conflicts(caller, &ty, str_of("cursor").as_deref()).await.map(|v| (200, v))),
            None => message(400, "Say which type."),
        },
        "/__climbos/sync/conflict" => match body.get("use").and_then(Value::as_str) {
            Some(u @ ("lost" | "kept")) if body.get("all").and_then(Value::as_bool) == Some(true) && u == "kept" => db(center.resolve_conflict(caller, None, false).await),
            Some(u @ ("lost" | "kept")) => match str_of("id") {
                Some(id) => db(center.resolve_conflict(caller, Some(&id), u == "lost").await),
                None => message(400, "Say which edit."),
            },
            _ => message(400, "Say which value to use: the one that lost, or the one there now."),
        },
        "/__climbos/sync/now" => {
            if center.paused() {
                message(409, "Sync is paused on this Mac. Resume it first.")
            } else {
                // Sync now is the sync loop's own retry: it skips the wait.
                (center.d.retry_now)();
                (200, json!({ "ok": true }))
            }
        }
        "/__climbos/sync/retry-failed" => {
            let keys = if body.get("all").and_then(Value::as_bool) == Some(true) {
                Some(None)
            } else {
                match (str_of("origin"), str_of("hlc")) {
                    (Some(o), Some(h)) => Some(Some(vec![(o, h)])),
                    _ => None,
                }
            };
            match keys {
                Some(k) => db(center.retry_failed(k).await.map(|v| (200, v))),
                None => message(400, "Say which change to retry, or all."),
            }
        }
        "/__climbos/sync/pause" => match body.get("for").and_then(Value::as_str).and_then(PauseChoice::parse) {
            Some(choice) => db(center.pause(caller, choice, str_of("deviceId").as_deref()).await),
            None => message(400, "Choose how long: 1 hour, until tomorrow, or until you resume."),
        },
        "/__climbos/sync/resume" => db(center.resume(caller, str_of("deviceId").as_deref()).await),
        "/__climbos/sync/diagnostics" => db(center.diagnostics(caller).await.map(|t| (200, json!({ "text": t })))),
        // Shared work (local compute phase 1's switch) isn't wired to this Mac's sync center yet.
        "/__climbos/sync/shared-work/pause" => {
            let choice = body.get("for").and_then(Value::as_str);
            if choice != Some("resume") && choice.and_then(PauseChoice::parse).is_none() {
                message(400, "Choose how long: 1 hour, until tomorrow, or until you resume.")
            } else {
                message(409, "Shared work isn't running on this Mac.")
            }
        }
        _ => message(404, "Not found."),
    })
}
