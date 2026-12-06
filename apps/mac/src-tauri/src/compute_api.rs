//! Local compute for Admin › Devices, moved from the engine (src/engine/compute/{controls,capability,api}.ts) with
//! the same rules, words and JSON:
//! - each Mac's controls (pause, CPU share, hours a day, bandwidth a day) and the team's defaults (device "*"), in the
//!   synced climbos_team.device_controls;
//! - this Mac's pause sent to the idle monitor (compute.rs), checked every 30 s (an Owner may pause it from another Mac);
//! - the capability report (tier, memory, cores, models, free disk in 5 GB steps, port 25) in the synced
//!   climbos_team.device_capabilities, written only when it changes, checked every 15 minutes;
//!   GET  /__climbos/devices/compute  every Mac's controls and capabilities, this Mac's live state, the team budget
//!   POST /__climbos/devices/compute  {deviceId | "*", paused?, cpuShare?, hoursPerDay?, bandwidthMbPerDay?}
//!
//! It runs with the rest of the native-models slice (native_models.rs): on native PostgreSQL, with the engine told to
//! leave its own LocalCompute monitor alone (`compute` in CLIMBOS_RUST_OWNS).

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::models::catalog::js;
use crate::query::{rows, text, Db, DbError, Row};

pub const TEAM_DEFAULTS_ID: &str = "*";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Controls {
    pub paused: bool,
    pub cpu_share: f64,
    pub hours_per_day: f64,
    pub bandwidth_mb_per_day: f64,
}

/// Built-in defaults until an Owner sets the team's own.
pub const BUILT_IN: Controls = Controls { paused: false, cpu_share: 50.0, hours_per_day: 8.0, bandwidth_mb_per_day: 2048.0 };

/// Values set on a Mac itself (the rest come from the team's defaults).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Own {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "js::opt")]
    pub cpu_share: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "js::opt")]
    pub hours_per_day: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", serialize_with = "js::opt")]
    pub bandwidth_mb_per_day: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceControls {
    pub paused: bool,
    #[serde(serialize_with = "js::num")]
    pub cpu_share: f64,
    #[serde(serialize_with = "js::num")]
    pub hours_per_day: f64,
    #[serde(serialize_with = "js::num")]
    pub bandwidth_mb_per_day: f64,
    pub own: Own,
    pub team_paused: bool,
    pub updated_by: Option<String>,
    pub updated_at: Option<String>,
}

fn num(r: Option<&Row>, k: &str) -> Option<f64> {
    match r?.get(k)? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse().ok(),
        _ => None,
    }
}

fn merge(row: Option<&Row>, team: Option<&Row>) -> DeviceControls {
    let t = Controls {
        paused: team.and_then(|r| r.get("paused")).and_then(Value::as_bool).unwrap_or(false),
        cpu_share: num(team, "cpu_share").unwrap_or(BUILT_IN.cpu_share),
        hours_per_day: num(team, "hours_per_day").unwrap_or(BUILT_IN.hours_per_day),
        bandwidth_mb_per_day: num(team, "bandwidth_mb_per_day").unwrap_or(BUILT_IN.bandwidth_mb_per_day),
    };
    let own = Own {
        paused: (row.and_then(|r| r.get("paused")).and_then(Value::as_bool) == Some(true)).then_some(true),
        cpu_share: num(row, "cpu_share"),
        hours_per_day: num(row, "hours_per_day"),
        bandwidth_mb_per_day: num(row, "bandwidth_mb_per_day"),
    };
    DeviceControls {
        paused: t.paused || own.paused == Some(true),
        cpu_share: own.cpu_share.unwrap_or(t.cpu_share),
        hours_per_day: own.hours_per_day.unwrap_or(t.hours_per_day),
        bandwidth_mb_per_day: own.bandwidth_mb_per_day.unwrap_or(t.bandwidth_mb_per_day),
        own,
        team_paused: t.paused,
        updated_by: row.and_then(|r| text(r, "updated_by")),
        updated_at: row.and_then(|r| text(r, "updated_at")),
    }
}

const SELECT: &str = "select device_id, paused, cpu_share, hours_per_day::text, bandwidth_mb_per_day, updated_by, updated_at::text from climbos_team.device_controls";

/// Every Mac's effective controls (and the team's defaults under "*").
pub async fn all_controls(db: &Db, devices: &[String]) -> Result<BTreeMap<String, DeviceControls>, DbError> {
    let all = rows(db.as_ref(), SELECT, vec![]).await?;
    let id = |r: &Row| text(r, "device_id").unwrap_or_default();
    let team = all.iter().find(|r| id(r) == TEAM_DEFAULTS_ID);
    let mut out = BTreeMap::new();
    out.insert(TEAM_DEFAULTS_ID.to_string(), merge(team, None));
    for d in devices {
        out.insert(d.clone(), merge(all.iter().find(|r| &id(r) == d), team));
    }
    Ok(out)
}

pub async fn controls_for(db: &Db, device: &str) -> Result<DeviceControls, DbError> {
    Ok(all_controls(db, &[device.to_string()]).await?.remove(device).expect("asked for"))
}

/// A change: absent keys stay, `Some(None)` goes back to the team's default.
#[derive(Clone, Debug, Default)]
pub struct Change {
    pub paused: Option<Value>,
    pub cpu_share: Option<Option<f64>>,
    pub hours_per_day: Option<Option<f64>>,
    pub bandwidth_mb_per_day: Option<Option<f64>>,
}

/// `(1000000).toLocaleString("en")`.
fn grouped(n: f64) -> String {
    let s = format!("{}", n as i64);
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i) % 3 == 0 {
            out.push(',');
        }
        out.push(c);
    }
    out
}

/// Checks a change; the message to show, or None.
pub fn check_change(c: &Change) -> Option<String> {
    if c.paused.as_ref().is_some_and(|p| !p.is_boolean()) {
        return Some("Pause is on or off.".into());
    }
    let range = |v: &Option<Option<f64>>, min: f64, max: f64, what: &str| match v {
        Some(Some(n)) if !(n.is_finite() && *n >= min && *n <= max) => Some(format!("{what} must be between {} and {}.", grouped(min), grouped(max))),
        _ => None,
    };
    range(&c.cpu_share, 5.0, 100.0, "The CPU share").or_else(|| range(&c.hours_per_day, 0.0, 24.0, "Hours a day")).or_else(|| range(&c.bandwidth_mb_per_day, 0.0, 1_000_000.0, "Bandwidth a day"))
}

/// Who changes: their Mac, whether they're an Owner or Admin, their email.
pub struct Who {
    pub this_device: Option<String>,
    pub is_admin: bool,
    pub email: Option<String>,
}

/// Saves a change for one Mac (or the team's defaults, "*"). Err(status, message).
pub async fn set_controls(db: &Db, target: &str, c: &Change, who: &Who) -> Result<DeviceControls, (u16, String)> {
    let allowed = if target == TEAM_DEFAULTS_ID { who.is_admin } else { Some(target) == who.this_device.as_deref() || who.is_admin };
    if !allowed {
        let m = if target == TEAM_DEFAULTS_ID { "Only Owners and Admins change the team's defaults." } else { "You can change your own Mac. Owners and Admins can change any Mac." };
        return Err((403, m.into()));
    }
    if let Some(problem) = check_change(c) {
        return Err((400, problem));
    }
    let db_err = |e: DbError| (500, e.message);
    if target != TEAM_DEFAULTS_ID && rows(db.as_ref(), "select 1 from climbos_team.devices where device_id = $1", vec![json!(target)]).await.map_err(db_err)?.is_empty() {
        return Err((404, "No such Mac.".into()));
    }
    // Numbers as JavaScript sends them (30, not 30.0): the integer columns read them as text.
    let n = |v: &Option<Option<f64>>| v.flatten().map_or(Value::Null, |x| if x.fract() == 0.0 { json!(x as i64) } else { json!(x) });
    rows(
        db.as_ref(),
        "insert into climbos_team.device_controls (device_id, paused, cpu_share, hours_per_day, bandwidth_mb_per_day, updated_by, updated_at)
     values ($1, coalesce($2::boolean, false), $3::integer, $4::numeric, $5::integer, $6, now())
     on conflict (device_id) do update set
       paused = case when $7 then coalesce($2::boolean, false) else device_controls.paused end,
       cpu_share = case when $8 then $3::integer else device_controls.cpu_share end,
       hours_per_day = case when $9 then $4::numeric else device_controls.hours_per_day end,
       bandwidth_mb_per_day = case when $10 then $5::integer else device_controls.bandwidth_mb_per_day end,
       updated_by = $6, updated_at = now()",
        vec![
            json!(target),
            c.paused.clone().unwrap_or(Value::Null),
            n(&c.cpu_share),
            n(&c.hours_per_day),
            n(&c.bandwidth_mb_per_day),
            json!(who.email),
            json!(c.paused.is_some()),
            json!(c.cpu_share.is_some()),
            json!(c.hours_per_day.is_some()),
            json!(c.bandwidth_mb_per_day.is_some()),
        ],
    )
    .await
    .map_err(db_err)?;
    if target == TEAM_DEFAULTS_ID {
        Ok(all_controls(db, &[]).await.map_err(db_err)?.remove(TEAM_DEFAULTS_ID).unwrap())
    } else {
        controls_for(db, target).await.map_err(db_err)
    }
}

// ------------------------------------------------------------------------------------------------ this Mac

/// The reasons the idle monitor gives, in words for Admin › Devices.
pub fn reason_text(r: &str) -> String {
    match r {
        "paused" => "Paused",
        "in_use" => "In use",
        "settling" => "Waiting for 3 quiet minutes",
        "idle_unknown" => "Can't tell when it was last used",
        "on_battery" => "On battery",
        "power_unknown" => "Power source unknown",
        "low_power" => "Low Power Mode",
        "hot" => "Running hot",
        "thermal_unknown" => "Temperature unknown",
        "metered" => "On a metered network",
        "constrained" => "Low Data Mode",
        "offline" => "Offline",
        "network_unknown" => "Checking the network",
        "no_shell" => "Runs only in the climbOS app",
        other => other,
    }
    .to_string()
}

/// What the team sees about a Mac: only slow-changing facts, so the row rarely changes. Keys sorted (reportKey).
pub fn report_of(cap: &Value, models: &[String]) -> Value {
    let mut m = models.to_vec();
    m.sort();
    let total = cap["memory"]["total"].as_f64().unwrap_or(0.0);
    let disk = cap["diskFree"].as_f64().map(|d| ((d / (5.0 * 1_073_741_824.0)).floor() * 5.0) as i64);
    let port25 = cap.get("port25").filter(|p| !p.is_null()).map(|p| json!({ "ok": p["ok"], "at": p["at"] }));
    let mut o = Map::new();
    o.insert("cores".into(), cap["cores"].clone());
    o.insert("diskFreeGb".into(), json!(disk));
    o.insert("memoryGb".into(), json!((total / 1_073_741_824.0).round() as i64));
    o.insert("models".into(), json!(m));
    o.insert("port25".into(), port25.unwrap_or(Value::Null));
    o.insert("tier".into(), cap["memory"]["tier"].clone());
    Value::Object(o)
}

/// What the idle monitor and capability probe answer (compute.rs); a fake in tests.
pub trait Monitor: Send + Sync {
    fn command(&self, command: &str, params: Value) -> Result<Value, String>;
}

pub struct AppMonitor;

impl Monitor for AppMonitor {
    fn command(&self, command: &str, params: Value) -> Result<Value, String> {
        crate::compute::handle(command, &params)
    }
}

pub struct LocalCompute {
    pub db: Db,
    pub monitor: Arc<dyn Monitor>,
    pub device_id: Arc<dyn Fn() -> Option<String> + Send + Sync>,
    pub data_dir: std::path::PathBuf,
    /// Names of the local AI models installed on this Mac.
    pub models: Arc<dyn Fn() -> Vec<String> + Send + Sync>,
    applied: Mutex<String>,
    published: Mutex<String>,
}

impl LocalCompute {
    pub fn new(db: Db, monitor: Arc<dyn Monitor>, device_id: Arc<dyn Fn() -> Option<String> + Send + Sync>, data_dir: std::path::PathBuf, models: Arc<dyn Fn() -> Vec<String> + Send + Sync>) -> Arc<LocalCompute> {
        Arc::new(LocalCompute { db, monitor, device_id, data_dir, models, applied: Mutex::default(), published: Mutex::default() })
    }

    /// Sends this Mac's pause to the idle monitor when it changed (its own switch, or the team's).
    pub async fn apply_controls(&self) -> Result<Option<DeviceControls>, String> {
        let Some(id) = (self.device_id)() else { return Ok(None) };
        let c = controls_for(&self.db, &id).await.map_err(|e| e.message)?;
        let want = json!({ "paused": c.paused, "idleSecs": 180 });
        let key = want.to_string();
        if *self.applied.lock().unwrap() != key {
            let m = Arc::clone(&self.monitor);
            tokio::task::spawn_blocking(move || m.command("compute.configure", want)).await.map_err(|e| e.to_string())??;
            *self.applied.lock().unwrap() = key;
        }
        Ok(Some(c))
    }

    /// The monitor's live answer for this Mac.
    pub fn live(&self) -> Option<Value> {
        self.monitor.command("compute.status", json!({})).ok()
    }

    /// The full capability (and, at most daily, the port-25 test), and the synced report when it changed.
    pub async fn refresh_report(&self, test_port25: bool) -> Result<Value, String> {
        let m = Arc::clone(&self.monitor);
        let params = json!({ "dataDir": self.data_dir.display().to_string(), "testPort25": test_port25 });
        let cap = tokio::task::spawn_blocking(move || m.command("compute.capability", params)).await.map_err(|e| e.to_string())??;
        let Some(id) = (self.device_id)() else { return Ok(cap) };
        let mut report = report_of(&cap, &(self.models)());
        // This Mac's copy of Common Crawl's link ranks (the team sees each Mac's; the file itself never syncs).
        report["ranks"] = crate::ranks_auto::team_summary(&self.data_dir);
        // This Mac's Background work setting (Settings › This Mac; the setting itself stays on this Mac).
        report["background"] = crate::bgwork::team_summary();
        let key = report.to_string();
        if *self.published.lock().unwrap() != key {
            // Written only when it changed, so the team's sync carries it rarely.
            rows(
                self.db.as_ref(),
                "insert into climbos_team.device_capabilities (device_id, report, report_hash, updated_at) values ($1, $2::jsonb, md5($3), now())
         on conflict (device_id) do update set report = excluded.report, report_hash = excluded.report_hash, updated_at = now()
         where device_capabilities.report_hash <> excluded.report_hash",
                vec![json!(id), json!(key), json!(key)],
            )
            .await
            .map_err(|e| e.message)?;
            *self.published.lock().unwrap() = key;
        }
        Ok(cap)
    }

    /// Controls every 30 s, the report at once and every 15 minutes.
    pub fn start(self: &Arc<Self>, log: Arc<dyn Fn(&str) + Send + Sync>) {
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            if let Err(e) = me.apply_controls().await {
                log(&format!("controls: {e}"));
            }
            if let Err(e) = me.refresh_report(true).await {
                log(&format!("capability report: {e}"));
            }
            let mut controls = tokio::time::interval(Duration::from_secs(30));
            let mut report = tokio::time::interval(Duration::from_secs(15 * 60));
            controls.tick().await;
            report.tick().await;
            loop {
                tokio::select! {
                    _ = controls.tick() => { let _ = me.apply_controls().await; }
                    _ = report.tick() => { let _ = me.refresh_report(true).await; }
                }
            }
        });
    }
}

// ------------------------------------------------------------------------------------------------ the endpoint

/// The team budget per provider, as the relay has it (None when it can't be reached), and the last refusal.
pub type BudgetStatus = Arc<dyn Fn() -> crate::query::BoxFut<'static, Option<Vec<Value>>> + Send + Sync>;

pub struct ApiDeps {
    pub compute: Option<Arc<LocalCompute>>,
    pub db: Db,
    pub budget: Option<BudgetStatus>,
    pub last_refusal: Arc<dyn Fn() -> Option<(String, String, i64)> + Send + Sync>,
    pub this_device: Option<String>,
    pub is_admin: bool,
    pub email: Option<String>,
}

/// The team budget, read at most once a minute.
async fn budget_status(b: &Option<BudgetStatus>) -> Option<Vec<Value>> {
    static CACHE: Mutex<Option<(i64, Option<Vec<Value>>)>> = Mutex::new(None);
    let b = b.as_ref()?;
    let now = crate::models::manager::iso::now_ms();
    if let Some((at, v)) = CACHE.lock().unwrap().clone() {
        if now - at < 60_000 {
            return v;
        }
    }
    let v = b().await;
    *CACHE.lock().unwrap() = Some((now, v.clone()));
    v
}

pub async fn compute_view(d: &ApiDeps) -> Result<Value, DbError> {
    let devices = rows(d.db.as_ref(), "select device_id, name from climbos_team.devices order by added_at", vec![]).await?;
    let ids: Vec<String> = devices.iter().map(|r| text(r, "device_id").unwrap_or_default()).collect();
    let controls = all_controls(&d.db, &ids).await?;
    let caps = rows(d.db.as_ref(), "select device_id, report, updated_at::text from climbos_team.device_capabilities", vec![]).await?;
    let cap_of = |id: &str| caps.iter().find(|r| text(r, "device_id").as_deref() == Some(id));
    let live = d.compute.as_ref().and_then(|c| c.live()).map(|mut s| {
        let words: Vec<String> = s["reasons"].as_array().map(|a| a.iter().filter_map(Value::as_str).map(reason_text).collect()).unwrap_or_default();
        s["reasonText"] = json!(words);
        s
    });
    let list: Vec<Value> = devices
        .iter()
        .zip(&ids)
        .map(|(r, id)| {
            let cap = cap_of(id);
            json!({ "deviceId": id, "name": text(r, "name").unwrap_or_default(), "controls": controls[id], "capability": cap.and_then(|c| c.get("report").cloned()), "reportedAt": cap.and_then(|c| text(c, "updated_at")) })
        })
        .collect();
    Ok(json!({
        "thisDevice": d.this_device,
        "canManage": d.is_admin,
        "team": controls[TEAM_DEFAULTS_ID],
        "devices": list,
        "live": live,
        "budget": budget_status(&d.budget).await,
        "lastRefusal": (d.last_refusal)().map(|(p, m, at)| json!({ "provider": p, "message": m, "at": at })),
    }))
}

/// One request to /__climbos/devices/compute; (status, body).
pub async fn compute_api(method: &str, body: &Value, d: &ApiDeps) -> (u16, Value) {
    if method == "GET" {
        return match compute_view(d).await {
            Ok(v) => (200, v),
            Err(e) => (500, json!({ "message": e.message })),
        };
    }
    if method != "POST" {
        return (405, json!({ "message": "GET or POST." }));
    }
    let target = match body.get("deviceId") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    };
    if target.is_empty() {
        return (400, json!({ "message": "Which Mac?" }));
    }
    let numeric = |k: &str| {
        body.get(k).map(|v| match v {
            Value::Null => None,
            Value::Number(n) => n.as_f64(),
            Value::String(s) => Some(s.trim().parse::<f64>().unwrap_or(if s.trim().is_empty() { 0.0 } else { f64::NAN })),
            Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
            _ => Some(f64::NAN),
        })
    };
    let change = Change { paused: body.get("paused").cloned(), cpu_share: numeric("cpuShare"), hours_per_day: numeric("hoursPerDay"), bandwidth_mb_per_day: numeric("bandwidthMbPerDay") };
    let who = Who { this_device: d.this_device.clone(), is_admin: d.is_admin, email: d.email.clone() };
    match set_controls(&d.db, &target, &change, &who).await {
        Err((status, message)) => (status, json!({ "message": message })),
        Ok(controls) => {
            // This Mac's pause reaches the idle monitor at once (others' on their next check, within 30 s of syncing).
            if Some(target.as_str()) == d.this_device.as_deref() || target == TEAM_DEFAULTS_ID {
                if let Some(c) = &d.compute {
                    let _ = c.apply_controls().await;
                }
            }
            (200, json!({ "ok": true, "controls": controls }))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::testing::TempCluster;
    use crate::query::fake::block_on;

    const MAC_A: &str = "aaaaaaaa00000001";
    const MAC_B: &str = "bbbbbbbb00000002";

    /// A cluster with the sync schema (the team tables) and two Macs.
    fn cluster() -> Option<(TempCluster, Db)> {
        let c = TempCluster::start()?;
        let db = block_on(async {
            let owner = crate::db::open_standalone(None, c.owner_target(), 2).await.expect("owner");
            owner.exec(crate::sync::store::SYNC_SCHEMA, None).await.expect("sync schema");
            owner.exec(&format!("insert into climbos_team.devices (device_id, name, is_sender) values ('{MAC_A}', 'Ann''s Mac', true), ('{MAC_B}', 'Bo''s Mac', false)"), None).await.expect("devices");
            let db: Db = c.service().await;
            db
        });
        Some((c, db))
    }

    fn admin() -> Who {
        Who { this_device: Some(MAC_A.into()), is_admin: true, email: Some("owner@example.test".into()) }
    }

    #[test]
    fn controls_start_from_built_in_then_the_team_then_the_mac() {
        let Some((_c, db)) = cluster() else { return };
        block_on(async {
            let c = all_controls(&db, &[MAC_A.into()]).await.unwrap();
            assert_eq!((c[MAC_A].cpu_share, c[MAC_A].own.clone()), (50.0, Own::default()));
            set_controls(&db, TEAM_DEFAULTS_ID, &Change { cpu_share: Some(Some(30.0)), hours_per_day: Some(Some(6.0)), ..Default::default() }, &admin()).await.unwrap();
            set_controls(&db, MAC_B, &Change { cpu_share: Some(Some(80.0)), ..Default::default() }, &admin()).await.unwrap();
            let c = all_controls(&db, &[MAC_A.into(), MAC_B.into()]).await.unwrap();
            assert_eq!((c[MAC_A].cpu_share, c[MAC_A].hours_per_day, c[MAC_A].bandwidth_mb_per_day), (30.0, 6.0, 2048.0));
            assert_eq!((c[MAC_B].cpu_share, c[MAC_B].own.cpu_share, c[MAC_B].updated_by.as_deref()), (80.0, Some(80.0), Some("owner@example.test")));
            // Null goes back to the team's default; the team switch pauses every Mac.
            set_controls(&db, MAC_B, &Change { cpu_share: Some(None), ..Default::default() }, &admin()).await.unwrap();
            set_controls(&db, TEAM_DEFAULTS_ID, &Change { paused: Some(json!(true)), ..Default::default() }, &admin()).await.unwrap();
            let c = all_controls(&db, &[MAC_A.into(), MAC_B.into()]).await.unwrap();
            assert!(c[MAC_B].cpu_share == 30.0 && c[MAC_B].paused && c[MAC_B].team_paused && c[MAC_A].paused);
            assert_eq!(serde_json::to_value(&c[MAC_B]).unwrap()["hoursPerDay"], json!(6));
        });
    }

    #[test]
    fn who_may_change_what() {
        let Some((_c, db)) = cluster() else { return };
        let member = Who { this_device: Some(MAC_A.into()), is_admin: false, email: Some("member@example.test".into()) };
        block_on(async {
            assert!(set_controls(&db, MAC_A, &Change { paused: Some(json!(true)), ..Default::default() }, &member).await.unwrap().paused);
            assert_eq!(set_controls(&db, MAC_B, &Change { paused: Some(json!(true)), ..Default::default() }, &member).await.unwrap_err().0, 403);
            assert_eq!(set_controls(&db, TEAM_DEFAULTS_ID, &Change { cpu_share: Some(Some(20.0)), ..Default::default() }, &member).await.unwrap_err(), (403, "Only Owners and Admins change the team's defaults.".to_string()));
            assert_eq!(set_controls(&db, MAC_A, &Change { cpu_share: Some(Some(2.0)), ..Default::default() }, &member).await.unwrap_err(), (400, "The CPU share must be between 5 and 100.".to_string()));
            assert_eq!(set_controls(&db, MAC_A, &Change { bandwidth_mb_per_day: Some(Some(-1.0)), ..Default::default() }, &member).await.unwrap_err(), (400, "Bandwidth a day must be between 0 and 1,000,000.".to_string()));
            assert_eq!(set_controls(&db, "cccccccc00000003", &Change { paused: Some(json!(true)), ..Default::default() }, &admin()).await.unwrap_err(), (404, "No such Mac.".to_string()));
        });
    }

    struct FakeMonitor(Mutex<Vec<(String, Value)>>);

    impl Monitor for FakeMonitor {
        fn command(&self, command: &str, params: Value) -> Result<Value, String> {
            self.0.lock().unwrap().push((command.into(), params));
            Ok(match command {
                "compute.capability" => json!({ "status": {}, "memory": { "tier": "16gb", "total": 17_179_869_184u64, "available": 0, "pressure": "normal" }, "diskFree": 129u64 << 30, "port25": { "ok": true, "host": "x", "banner": null, "error": null, "at": 1 }, "cores": 10 }),
                "compute.status" => json!({ "mayWork": false, "reasons": ["paused", "settling"], "calmSecs": 0, "reading": {}, "controls": { "paused": true, "idleSecs": 180 }, "monitor": {} }),
                _ => json!({}),
            })
        }
    }

    #[test]
    fn this_mac_sends_its_pause_reports_when_changed_and_answers_the_page() {
        let Some((_c, db)) = cluster() else { return };
        let monitor = Arc::new(FakeMonitor(Mutex::new(vec![])));
        let models = Arc::new(Mutex::new(vec!["e5-small".to_string()]));
        let m2 = Arc::clone(&models);
        let compute = LocalCompute::new(db.clone(), monitor.clone(), Arc::new(|| Some(MAC_A.to_string())), "/tmp/data".into(), Arc::new(move || m2.lock().unwrap().clone()));
        tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap().block_on(async {
            compute.apply_controls().await.unwrap();
            compute.refresh_report(true).await.unwrap();
            let calls = monitor.0.lock().unwrap().clone();
            assert_eq!(calls[0], ("compute.configure".to_string(), json!({ "paused": false, "idleSecs": 180 })));
            assert_eq!(calls[1], ("compute.capability".to_string(), json!({ "dataDir": "/tmp/data", "testPort25": true })));
            let row = rows(db.as_ref(), "select report from climbos_team.device_capabilities where device_id = $1", vec![json!(MAC_A)]).await.unwrap();
            assert_eq!(row[0]["report"], json!({ "tier": "16gb", "memoryGb": 16, "cores": 10, "models": ["e5-small"], "diskFreeGb": 125, "port25": { "ok": true, "at": 1 }, "ranks": { "state": "missing", "release": null }, "background": { "mode": "keep_fast" } }));
            // Written again only when the report changes (the row's version moves only then).
            let version = || async { rows(db.as_ref(), "select xmin::text as v from climbos_team.device_capabilities where device_id = $1", vec![json!(MAC_A)]).await.unwrap()[0]["v"].clone() };
            let first = version().await;
            compute.refresh_report(false).await.unwrap();
            assert_eq!(version().await, first);
            models.lock().unwrap().push("gliner".into());
            compute.refresh_report(false).await.unwrap();
            assert_ne!(version().await, first);

            let deps = ApiDeps { compute: Some(Arc::clone(&compute)), db: db.clone(), budget: None, last_refusal: Arc::new(|| None), this_device: Some(MAC_A.into()), is_admin: false, email: Some("member@example.test".into()) };
            let (s, out) = compute_api("POST", &json!({ "deviceId": MAC_A, "paused": true }), &deps).await;
            assert_eq!((s, out["ok"].clone(), out["controls"]["paused"].clone()), (200, json!(true), json!(true)));
            assert_eq!(monitor.0.lock().unwrap().iter().rev().find(|c| c.0 == "compute.configure").unwrap().1, json!({ "paused": true, "idleSecs": 180 }));
            let (s, v) = compute_api("GET", &Value::Null, &deps).await;
            assert_eq!(s, 200);
            assert_eq!((v["thisDevice"].clone(), v["canManage"].clone(), v["budget"].clone(), v["lastRefusal"].clone()), (json!(MAC_A), json!(false), Value::Null, Value::Null));
            assert_eq!(v["devices"][0]["deviceId"], MAC_A);
            assert_eq!(v["devices"][0]["controls"]["paused"], true);
            assert_eq!(v["devices"][0]["capability"]["tier"], "16gb");
            assert_eq!((v["devices"][1]["controls"]["paused"].clone(), v["devices"][1]["capability"].clone()), (json!(false), Value::Null));
            assert_eq!(v["live"]["reasonText"], json!(["Paused", "Waiting for 3 quiet minutes"]));
            assert_eq!(compute_api("POST", &json!({ "deviceId": MAC_B, "paused": true }), &deps).await.0, 403);
            assert_eq!(compute_api("POST", &json!({}), &deps).await, (400, json!({ "message": "Which Mac?" })));
            assert_eq!(compute_api("PUT", &Value::Null, &deps).await, (405, json!({ "message": "GET or POST." })));
        });
    }

    #[test]
    fn free_disk_is_rounded_so_small_changes_dont_rewrite_the_report() {
        let cap = |gb: f64| json!({ "memory": { "tier": "8gb", "total": 8u64 << 30 }, "diskFree": (gb * 1_073_741_824.0) as u64, "port25": null, "cores": 8 });
        assert_eq!(report_of(&cap(64.9), &[])["diskFreeGb"], 60);
        assert_eq!(report_of(&cap(61.0), &[])["diskFreeGb"], 60);
        assert_eq!(check_change(&Change { paused: Some(json!("yes")), ..Default::default() }).as_deref(), Some("Pause is on or off."));
    }
}
