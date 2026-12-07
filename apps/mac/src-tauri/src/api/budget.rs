//! The team budget for paid calls, in the relay's ledger (apps/mac/src/engine/compute/budget.ts and
//! apps/worker/src/team-budget.ts; the relay side is apps/relay/src/budget.ts, docs/local-compute-plan.md "3. Budget
//! ledger"). Every paid call first reserves from the team's monthly cap, then settles what it cost, so no two Macs
//! can overspend together. Never spends without a reservation: no team, or the relay out of reach, and the call is
//! refused with a message saying so. A settle or release that can't be delivered is kept and retried; until it
//! arrives the relay counts the hold in full, so the team is never under-counted.
//!
//! The relay protocol is the TypeScript's: `POST <relay>/v1/teams/<team tag>/<action>` with the team's relay token
//! as the bearer, actions `budget_reserve`, `budget_settle`, `budget_release`, `budget_status`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::sync::crypto::{self, Team};

pub type TeamFn = Arc<dyn Fn() -> Option<Team> + Send + Sync>;
pub type UrlFn = Arc<dyn Fn() -> String + Send + Sync>;

/// The paid providers the adapters reserve for (team-budget.ts PAID_PROVIDERS): label, cap setting, unit, default.
pub fn paid_provider(p: &str) -> Option<(&'static str, &'static str, &'static str, f64)> {
    match p {
        "hunter" => Some(("Hunter", "hunter_monthly_cap_credits", "credits", 50.0)),
        "dataforseo" => Some(("DataForSEO", "dataforseo_monthly_cap_usd", "usd", 10.0)),
        // Website visitor reveal's paid lookups: the relay holds them on this cap itself (apps/relay/src/reveal.ts).
        "ip_reveal" => Some(("Company lookups for website visits", "ip_reveal_monthly_cap_usd", "usd", 5.0)),
        _ => None,
    }
}

/// Why a paid call didn't happen.
#[derive(Debug, Clone, PartialEq)]
pub struct Refused {
    pub message: String,
    /// no_team, offline, cap_reached, no_cap or busy.
    pub reason: &'static str,
    pub provider: String,
}

/// One hold.
#[derive(Debug, Clone, PartialEq)]
pub struct Reservation {
    pub token: String,
    pub provider: String,
    pub amount: f64,
}

/// What the relay says about one bucket after a reservation.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BucketAnswer {
    pub granted: bool,
    pub token: String,
    pub reason: Option<String>,
    pub cap: f64,
    pub spent: f64,
    pub held: f64,
    pub remaining: f64,
    pub month: Option<String>,
}

fn fmt(n: f64, unit: Option<&str>) -> String {
    if unit == Some("usd") {
        format!("${n:.2}")
    } else {
        format!("{} {}", (n * 100.0).round() / 100.0, unit.unwrap_or("credits"))
    }
}

/// The client for the relay's ledger.
pub struct RelayBudget {
    pub team: TeamFn,
    pub relay_url: UrlFn,
    pub timeout: Duration,
    undelivered: Mutex<Vec<(String, Value)>>,
    /// The last paid call refused here, for Admin › Devices and the logs: (provider, message, when ms).
    pub last_refusal: Mutex<Option<(String, String, i64)>>,
}

impl RelayBudget {
    pub fn new(team: TeamFn, relay_url: UrlFn) -> RelayBudget {
        RelayBudget { team, relay_url, timeout: Duration::from_secs(10), undelivered: Mutex::new(Vec::new()), last_refusal: Mutex::new(None) }
    }

    /// The app's: the team and relay from the Rust runtime (native-sync).
    pub fn for_app() -> RelayBudget {
        RelayBudget::new(Arc::new(|| crate::runtime::get().and_then(|r| r.team())), Arc::new(|| crate::runtime::get().map(|r| r.relay_url()).unwrap_or_default()))
    }

    /// One relay call.
    pub async fn call(&self, action: &str, body: &Value) -> Result<Value, String> {
        let team = (self.team)().ok_or("No team")?;
        let url = format!("{}/v1/teams/{}/{action}", (self.relay_url)().trim_end_matches('/'), crypto::team_tag(&team.team_id));
        let token = crypto::relay_token(&team.team_id, &team.team_key)?;
        let res = reqwest::Client::new()
            .post(url)
            .header("authorization", format!("Bearer {token}"))
            .header("content-type", "application/json")
            .timeout(self.timeout)
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        let out: Value = res.text().await.ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(json!({}));
        if !(200..300).contains(&status) {
            return Err(out["error"].as_str().map(str::to_string).unwrap_or_else(|| format!("climbOS cloud answered {status}")));
        }
        Ok(out)
    }

    fn refuse(&self, provider: &str, message: String, reason: &'static str) -> Refused {
        *self.last_refusal.lock().unwrap_or_else(|e| e.into_inner()) = Some((provider.to_string(), message.clone(), chrono::Utc::now().timestamp_millis()));
        let label = paid_provider(provider).map(|p| p.0).unwrap_or(provider);
        eprintln!("[budget] {label}: {message}");
        Refused { message, reason, provider: provider.to_string() }
    }

    /// Holds `amount` of a paid provider's monthly cap for one call; `cap` is the team setting (value, unit, set at).
    pub async fn reserve(&self, provider: &str, amount: f64, cap: (f64, &str, i64)) -> Result<Reservation, Refused> {
        let label = paid_provider(provider).map(|p| p.0).unwrap_or(provider);
        let Some(team) = (self.team)() else {
            return Err(self.refuse(provider, format!("This Mac isn't in a team yet, so climbOS can't check the team's {label} budget. Nothing was spent."), "no_team"));
        };
        self.retry_undelivered().await;
        let token = crypto::hex(&crypto::random_bytes(16));
        let body = json!({ "provider": provider, "amount": amount, "token": token, "device": team.device_id, "cap": { "cap": cap.0, "unit": cap.1, "setAt": cap.2 } });
        let out = match self.call("budget_reserve", &body).await {
            Ok(o) => o,
            Err(_) => return Err(self.refuse(provider, format!("climbOS couldn't reach the team's budget in the climbOS cloud, so it didn't call {label} (a paid service). Nothing was spent; it tries again when this Mac is back online."), "offline")),
        };
        if out["granted"] == true {
            return Ok(Reservation { token, provider: provider.to_string(), amount });
        }
        Err(match out["reason"].as_str() {
            Some("cap_reached") => self.refuse(provider, format!("The team's {label} budget for this month is used up ({} left). An Owner or Admin can raise it in Admin › Data sources.", fmt(out["remaining"].as_f64().unwrap_or(0.0), out["unit"].as_str())), "cap_reached"),
            Some("no_cap") => self.refuse(provider, format!("The team has no {label} budget set yet, so nothing was called."), "no_cap"),
            _ => self.refuse(provider, format!("The team's {label} budget is busy with too many open calls; try again in a few minutes."), "busy"),
        })
    }

    pub async fn settle(&self, r: &Reservation, actual: f64) {
        self.deliver("budget_settle", json!({ "token": r.token, "actual": actual.max(0.0) })).await;
    }

    pub async fn release(&self, r: &Reservation) {
        self.deliver("budget_release", json!({ "token": r.token })).await;
    }

    /// Settles and releases waiting to reach the relay.
    pub fn pending(&self) -> usize {
        self.undelivered.lock().unwrap_or_else(|e| e.into_inner()).len()
    }

    /// Sends a settle or release; kept for later (at most 1000) when it can't be. Returns the relay's answer.
    pub async fn deliver(&self, action: &str, body: Value) -> Option<Value> {
        match self.call(action, &body).await {
            Ok(v) => Some(v),
            Err(e) => {
                let mut u = self.undelivered.lock().unwrap_or_else(|e| e.into_inner());
                if u.len() < 1000 {
                    u.push((action.to_string(), body));
                }
                eprintln!("[budget] budget {} not delivered yet: {e}", action.trim_start_matches("budget_"));
                None
            }
        }
    }

    /// Sends what couldn't be delivered before (before each reservation, and now and then).
    pub async fn retry_undelivered(&self) {
        let waiting: Vec<(String, Value)> = std::mem::take(&mut *self.undelivered.lock().unwrap_or_else(|e| e.into_inner()));
        for (i, (action, body)) in waiting.iter().enumerate() {
            if self.call(action, body).await.is_err() {
                self.undelivered.lock().unwrap_or_else(|e| e.into_inner()).extend(waiting[i..].iter().cloned());
                return;
            }
        }
    }

    /// This month's budget per provider as the relay has it (None when it can't be reached).
    pub async fn status(&self) -> Option<Vec<Value>> {
        (self.team)()?;
        self.call("budget_status", &json!({})).await.ok().map(|v| v["providers"].as_array().cloned().unwrap_or_default())
    }

    /// Holds `amount` dollars from a bucket of the ledger with the cap the Mac knows (the cloud AI limits use buckets
    /// "ai_cloud", "ai_<provider>" and "ai_day_<yyyymmdd>"). Errors when the relay can't be reached.
    pub async fn reserve_bucket(&self, bucket: &str, amount: f64, cap: f64, set_at: i64) -> Result<BucketAnswer, String> {
        let team = (self.team)().ok_or("No team")?;
        self.retry_undelivered().await;
        let token = crypto::hex(&crypto::random_bytes(16));
        let out = self.call("budget_reserve", &json!({ "provider": bucket, "amount": amount, "token": token, "device": team.device_id, "cap": { "cap": cap, "unit": "usd", "setAt": set_at } })).await?;
        Ok(BucketAnswer {
            granted: out["granted"] == true,
            token,
            reason: out["reason"].as_str().map(str::to_string),
            cap: out["cap"].as_f64().unwrap_or(cap),
            spent: out["spent"].as_f64().unwrap_or(0.0),
            held: out["held"].as_f64().unwrap_or(0.0),
            remaining: out["remaining"].as_f64().unwrap_or(0.0),
            month: out["month"].as_str().map(str::to_string),
        })
    }
}

/// The cap a Mac sends with each reservation (team-budget.ts teamCap): the team setting's value in whole units and
/// when it was set (the newest wins in the relay), else the provider's default.
pub async fn team_cap(db: &crate::db::Service, provider: &str) -> (f64, &'static str, i64) {
    let Some((_, setting, unit, fallback)) = paid_provider(provider) else { return (0.0, "credits", 0) };
    let req = crate::db::QueryRequest {
        sql: "select (s.value #>> '{}')::numeric::text as n, (extract(epoch from s.updated_at) * 1000)::bigint::text as at from public.platform_settings s where s.key = $1 and jsonb_typeof(s.value) = 'number'".into(),
        params: vec![json!(setting)],
        ..Default::default()
    };
    let row = db.query(&req).await.ok().and_then(|r| r.rows.into_iter().next());
    let n = row.as_ref().and_then(|r| r["n"].as_str()).and_then(|n| n.parse::<f64>().ok()).filter(|n| n.is_finite() && *n >= 0.0);
    let at = row.as_ref().and_then(|r| r["at"].as_str()).and_then(|a| a.parse::<i64>().ok()).unwrap_or(0);
    (n.map(f64::floor).unwrap_or(fallback), unit, at)
}

/// The app's ledger client (the team and relay from the Rust runtime), shared by the cloud AI limits and the paid
/// adapters; settles and releases that couldn't be delivered are retried every minute.
pub fn app_relay() -> Arc<RelayBudget> {
    use std::sync::OnceLock;
    static RELAY: OnceLock<Arc<RelayBudget>> = OnceLock::new();
    RELAY
        .get_or_init(|| {
            let relay = Arc::new(RelayBudget::for_app());
            let r = relay.clone();
            crate::rt::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    r.retry_undelivered().await;
                }
            });
            relay
        })
        .clone()
}

/// A fake ledger for the fake relay (sync/cloud.rs `fake`), following apps/relay/src/budget.ts: caps (newest wins),
/// holds that lapse after 15 minutes and count in full, settle and release, the month's spend.
pub mod fake {
    use std::collections::HashMap;

    use serde_json::{json, Value};

    #[derive(Default)]
    pub struct Ledger {
        /// provider → (cap micros, unit, set at)
        caps: HashMap<String, (i64, String, i64)>,
        /// provider → spent micros (this month)
        spent: HashMap<String, i64>,
        /// token → (provider, amount micros, state, actual)
        holds: HashMap<String, (String, i64, String, Option<i64>)>,
    }

    const MICRO: f64 = 1_000_000.0;

    fn micros(v: &Value) -> Option<i64> {
        let n = v.as_f64()?;
        (0.0..=1_000_000.0).contains(&n).then(|| (n * MICRO).round() as i64)
    }

    fn month() -> String {
        chrono::Utc::now().format("%Y-%m").to_string()
    }

    impl Ledger {
        fn set_cap(&mut self, provider: &str, c: &Value) -> bool {
            let (Some(cap), Some(unit), Some(at)) = (micros(&c["cap"]), c["unit"].as_str(), c["setAt"].as_f64()) else { return false };
            let newer = self.caps.get(provider).is_none_or(|old| at as i64 > old.2);
            if newer {
                self.caps.insert(provider.into(), (cap, unit.into(), at as i64));
            }
            true
        }

        fn budget(&self, provider: &str) -> Option<Value> {
            let (cap, unit, _) = self.caps.get(provider)?;
            let spent = *self.spent.get(provider).unwrap_or(&0);
            let held: i64 = self.holds.values().filter(|h| h.0 == provider && h.2 == "held").map(|h| h.1).sum();
            Some(json!({ "provider": provider, "unit": unit, "cap": *cap as f64 / MICRO, "spent": spent as f64 / MICRO, "held": held as f64 / MICRO, "remaining": (cap - spent - held).max(0) as f64 / MICRO, "month": month() }))
        }

        fn merge(a: Value, b: Option<Value>) -> Value {
            let mut a = a;
            if let (Some(o), Some(Value::Object(b))) = (a.as_object_mut(), b) {
                o.extend(b);
            }
            a
        }

        /// One budget action: (status, body).
        pub fn answer(&mut self, action: &str, input: &Value) -> (u16, Value) {
            match action {
                "budget_status" => {
                    let mut ps: Vec<&String> = self.caps.keys().collect();
                    ps.sort();
                    (200, json!({ "providers": ps.iter().filter_map(|p| self.budget(p)).collect::<Vec<_>>(), "month": month() }))
                }
                "budget_reserve" => {
                    let provider = input["provider"].as_str().unwrap_or("").to_string();
                    let token = input["token"].as_str().unwrap_or("").to_string();
                    let Some(amount) = micros(&input["amount"]).filter(|a| *a > 0) else { return (400, json!({ "error": "Bad reservation" })) };
                    if token.len() != 32 || provider.is_empty() {
                        return (400, json!({ "error": "Bad reservation" }));
                    }
                    if input.get("cap").is_some() && !self.set_cap(&provider, &input["cap"]) {
                        return (400, json!({ "error": "Bad cap" }));
                    }
                    if let Some(h) = self.holds.get(&token) {
                        return (200, Self::merge(json!({ "granted": h.2 == "held", "token": token }), self.budget(&provider)));
                    }
                    let Some(b) = self.budget(&provider) else { return (200, json!({ "granted": false, "reason": "no_cap", "provider": provider })) };
                    if amount > (b["remaining"].as_f64().unwrap_or(0.0) * MICRO).round() as i64 {
                        return (200, Self::merge(json!({ "granted": false, "reason": "cap_reached" }), Some(b)));
                    }
                    self.holds.insert(token.clone(), (provider.clone(), amount, "held".into(), None));
                    (200, Self::merge(json!({ "granted": true, "token": token }), self.budget(&provider)))
                }
                "budget_settle" | "budget_release" => {
                    let token = input["token"].as_str().unwrap_or("").to_string();
                    let Some(h) = self.holds.get(&token).cloned() else { return (404, json!({ "error": "No such reservation" })) };
                    if action == "budget_settle" {
                        let Some(actual) = micros(&input["actual"]) else { return (400, json!({ "error": "Bad settle" })) };
                        if h.2 != "settled" {
                            *self.spent.entry(h.0.clone()).or_default() += actual;
                            self.holds.insert(token, (h.0.clone(), h.1, "settled".into(), Some(actual)));
                        }
                    } else if h.2 == "held" {
                        self.holds.insert(token, (h.0.clone(), h.1, "released".into(), None));
                    }
                    (200, Self::merge(json!({ "ok": true }), self.budget(&h.0)))
                }
                _ => (404, json!({ "error": "Not found" })),
            }
        }

        /// Holds still open (tests).
        pub fn open_holds(&self) -> usize {
            self.holds.values().filter(|h| h.2 == "held").count()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::cloud::fake::FakeRelay;

    #[test]
    fn paid_calls_reserve_settle_and_wait_out_outages() {
        let relay = FakeRelay::start();
        let team = crypto::new_team("0123456789abcdef", "k", "u", Some(&relay.url));
        let token = crypto::relay_token(&team.team_id, &team.team_key).unwrap();
        relay.store.lock().unwrap().token_hash = Some(crypto::hex(&crypto::sha256(token.as_bytes())));
        let (t, u) = (team.clone(), relay.url.clone());
        let b = RelayBudget::new(Arc::new(move || Some(t.clone())), Arc::new(move || u.clone()));
        crate::rt::block_on(async {
            // A cap of 50 Hunter credits: 30 held and settled at 20, then 35 more is too much.
            let r = b.reserve("hunter", 30.0, (50.0, "credits", 1)).await.unwrap();
            b.settle(&r, 20.0).await;
            let refused = b.reserve("hunter", 35.0, (50.0, "credits", 1)).await.unwrap_err();
            assert_eq!(refused.reason, "cap_reached");
            assert_eq!(refused.message, "The team's Hunter budget for this month is used up (30 credits left). An Owner or Admin can raise it in Admin › Data sources.");
            let st = b.status().await.unwrap();
            assert_eq!(st[0]["spent"], 20.0);
            // An outage: the reservation is refused (nothing spent); a release waits and is delivered later.
            let r = b.reserve("hunter", 5.0, (50.0, "credits", 1)).await.unwrap();
            relay.store.lock().unwrap().fail_with = Some(503);
            assert_eq!(b.reserve("hunter", 1.0, (50.0, "credits", 1)).await.unwrap_err().reason, "offline");
            b.release(&r).await;
            assert_eq!(b.pending(), 1);
            relay.store.lock().unwrap().fail_with = None;
            b.retry_undelivered().await;
            assert_eq!(b.pending(), 0);
            assert_eq!(relay.store.lock().unwrap().budget.open_holds(), 0);
            // No team: refused without a call.
            let none = RelayBudget::new(Arc::new(|| None), Arc::new(String::new));
            assert_eq!(none.reserve("dataforseo", 1.0, (10.0, "usd", 1)).await.unwrap_err().reason, "no_team");
        });
    }
}
