//! macOS notifications for alerts (docs/intelligence-plan.md, step 4), moved from the engine
//! (src/engine/alert-notifier.ts) with the same behaviour. The worker's intel_alerts task writes alerts on whichever
//! Mac holds the sending lease, sync brings them to every Mac, and each Mac shows its own person's High and Very High
//! ones through alerts.rs. Many arriving together become one summary. Clicking one opens its page (alerts.rs).
//!
//! The person's choices (user_settings.alert_prefs: the Mac channel, mute) are checked with
//! public.alert_channel_on(), and the alert types they keep on for the Mac with public.alert_type_on(). What has been
//! shown is remembered on this Mac only (climbos_local.settings "alerts_notified_through"), never synced, so each Mac
//! shows each alert once. The first run starts from now: alerts from before the app started are in the bell.
//!
//! A small indexed query once a minute.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::query::{first, rows, text, Db, DbError};

pub const CURSOR_KEY: &str = "alerts_notified_through";
pub const NOTIFY_EVERY: Duration = Duration::from_secs(60);

/// Shows one notification ({title, body, link}); alerts::notify in the app.
pub type Notify = Arc<dyn Fn(&Value) -> Result<Value, String> + Send + Sync>;

pub struct Deps {
    pub db: Db,
    /// None without a notification centre (tests of the off path).
    pub notify: Option<Notify>,
    /// The person signed in on this Mac (None: nobody, nothing is shown).
    pub user_id: Arc<dyn Fn() -> crate::query::BoxFut<'static, Option<String>> + Send + Sync>,
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
}

#[derive(Debug, Clone)]
pub struct MacAlert {
    pub workspace_slug: String,
    pub kind: String,
    pub level: String,
    pub title: String,
    pub body: Option<String>,
    pub link: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MacNotification {
    pub title: String,
    pub body: String,
    pub link: String,
}

/// packages/leads/src/intel/alerts.ts ALERT_TYPE_LABEL.
fn type_label(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "high_value_signal" => "High-value signal",
        "intent_band" => "Newly High or Very High intent",
        "tender" => "New tender match",
        "funding" => "Funding",
        "leadership" => "Leadership change",
        "job_post" => "Relevant job post",
        "tech_replacement" => "Technology replaced",
        "expansion" => "Expansion",
        "score_jump" => "Opportunity score jump",
        "website_intent" => "Buying intent on your website",
        _ => return None,
    })
}

/// "…" after n-1 characters (counted in UTF-16 units, as the TypeScript did), trailing spaces trimmed first.
fn cut(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= n {
        return s.to_string();
    }
    let head = String::from_utf16_lossy(&units[..n - 1]);
    format!("{}…", head.trim_end())
}

/// packages/leads/src/intel/alerts.ts macNotificationsFor: High and Very High only; more than `group_over` become one.
pub fn mac_notifications_for(alerts: &[MacAlert], group_over: usize) -> Vec<MacNotification> {
    let strong: Vec<&MacAlert> = alerts.iter().filter(|a| a.level == "high" || a.level == "very_high").collect();
    if strong.is_empty() {
        return Vec::new();
    }
    if strong.len() <= group_over {
        return strong
            .iter()
            .map(|a| MacNotification { title: a.title.clone(), body: a.body.clone().unwrap_or_else(|| type_label(&a.kind).unwrap_or("New alert").to_string()), link: a.link.clone() })
            .collect();
    }
    let mut slugs: Vec<&str> = Vec::new();
    for a in &strong {
        if !slugs.contains(&a.workspace_slug.as_str()) {
            slugs.push(&a.workspace_slug);
        }
    }
    let names: Vec<&str> = strong.iter().take(2).map(|a| a.title.as_str()).collect();
    let more = if strong.len() > 2 { format!(" and {} more", strong.len() - 2) } else { String::new() };
    vec![MacNotification {
        title: format!("{} new alerts", strong.len()),
        body: cut(&format!("{}{more}", names.join("; ")), 200),
        link: if slugs.len() == 1 { format!("/app/{}/leads/signals?view=alerts", slugs[0]) } else { "/app".into() },
    }]
}

const ALERTS_SQL: &str = "select a.id::text, w.slug, a.type, a.level, a.title, a.body, public.workspace_path(a.workspace_id, a.page) as link, a.created_at::text as created_at
       from public.intel_alerts a
       join public.workspace_members m on m.workspace_id = a.workspace_id and m.user_id = $1
       join public.workspaces w on w.id = a.workspace_id
       where a.created_at > $2::timestamptz and a.created_at <= $3::timestamptz
         and public.alert_type_on($1, 'mac', a.type)
       order by a.created_at
       limit 200";

/// One pass: shows what arrived since the last pass. Returns how many notifications were shown.
pub async fn notify_new_alerts(d: &Deps) -> Result<usize, DbError> {
    let Some(notify) = d.notify.as_ref() else { return Ok(0) };
    let Some(uid) = (d.user_id)().await else { return Ok(0) };
    let db = d.db.as_ref();
    let now = text(rows(db, "select now()::text as now", vec![]).await?.first().unwrap_or(&Default::default()), "now").unwrap_or_default();
    let saved = first(&rows(db, "select value from climbos_local.settings where key = $1", vec![json!(CURSOR_KEY)]).await?, "value");
    let save = |at: String| async move { rows(db, "insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", vec![json!(CURSOR_KEY), json!(at)]).await };
    let saved = match saved {
        Value::String(s) if !s.is_empty() => s,
        _ => {
            save(now).await?;
            return Ok(0);
        }
    };
    let found = rows(db, ALERTS_SQL, vec![json!(uid), json!(saved), json!(now)]).await?;
    // Move on before showing, so a failed notification is never repeated every minute.
    save(now).await?;
    if found.is_empty() {
        return Ok(0);
    }
    let on = first(&rows(db, "select public.alert_channel_on($1, 'mac') as on", vec![json!(uid)]).await?, "on");
    if on != Value::Bool(true) {
        return Ok(0);
    }
    let alerts: Vec<MacAlert> = found
        .iter()
        .map(|r| MacAlert {
            workspace_slug: text(r, "slug").unwrap_or_default(),
            kind: text(r, "type").unwrap_or_default(),
            level: text(r, "level").unwrap_or_default(),
            title: text(r, "title").unwrap_or_default(),
            body: r.get("body").and_then(Value::as_str).map(str::to_string),
            link: r.get("link").and_then(Value::as_str).unwrap_or("/app").to_string(),
        })
        .collect();
    let mut shown = 0;
    for n in mac_notifications_for(&alerts, 3) {
        match notify(&json!({ "title": n.title, "body": n.body, "link": n.link })) {
            Ok(_) => shown += 1,
            Err(e) => (d.log)(&format!("notification not shown: {e}")),
        }
    }
    Ok(shown)
}

/// Where task reminders were shown up to on this Mac (climbos_local.settings), as for alerts.
pub const TASK_CURSOR_KEY: &str = "task_reminders_notified_through";

/// The signed-in person's task reminders that reached this Mac's bell (the task_reminders job writes them on the Mac
/// holding the sending lease; sync brings them here), still unread.
const TASK_REMINDERS_SQL: &str = "select n.title, n.body, n.link, n.created_at::text as created_at
       from public.notifications n
       where n.user_id = $1::uuid and n.kind = 'task.due' and n.read_at is null
         and n.created_at > $2::timestamptz and n.created_at <= $3::timestamptz
       order by n.created_at
       limit 50";

/// Task reminders as macOS notifications: one each, or one summary that opens My tasks when more than `group_over`.
pub fn task_notifications_for(found: &[crate::query::Row], group_over: usize) -> Vec<MacNotification> {
    let one = |r: &crate::query::Row| MacNotification {
        title: cut(r.get("title").and_then(Value::as_str).unwrap_or("Task due"), 200),
        body: cut(r.get("body").and_then(Value::as_str).unwrap_or("A task is due"), 200),
        link: r.get("link").and_then(Value::as_str).unwrap_or("/app").to_string(),
    };
    if found.len() <= group_over {
        return found.iter().map(one).collect();
    }
    let names: Vec<String> = found.iter().take(2).map(|r| r.get("title").and_then(Value::as_str).unwrap_or("").trim_start_matches("Task due: ").to_string()).collect();
    let first = one(&found[0]).link;
    // "/app/acme/tasks?task=…" → "/app/acme/tasks".
    let link = first.split_once('?').map(|(p, _)| p.to_string()).unwrap_or(first);
    vec![MacNotification { title: format!("{} tasks due", found.len()), body: cut(&format!("{} and {} more", names.join("; "), found.len() - names.len()), 200), link }]
}

/// One pass for task reminders: shows those that arrived since the last pass. Returns how many were shown.
pub async fn notify_task_reminders(d: &Deps) -> Result<usize, DbError> {
    let Some(notify) = d.notify.as_ref() else { return Ok(0) };
    let Some(uid) = (d.user_id)().await else { return Ok(0) };
    let db = d.db.as_ref();
    let now = text(rows(db, "select now()::text as now", vec![]).await?.first().unwrap_or(&Default::default()), "now").unwrap_or_default();
    let saved = first(&rows(db, "select value from climbos_local.settings where key = $1", vec![json!(TASK_CURSOR_KEY)]).await?, "value");
    let save = |at: String| async move { rows(db, "insert into climbos_local.settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value", vec![json!(TASK_CURSOR_KEY), json!(at)]).await };
    let saved = match saved {
        Value::String(s) if !s.is_empty() => s,
        _ => {
            save(now).await?;
            return Ok(0);
        }
    };
    let found = rows(db, TASK_REMINDERS_SQL, vec![json!(uid), json!(saved), json!(now)]).await?;
    save(now).await?;
    let mut shown = 0;
    for n in task_notifications_for(&found, 3) {
        match notify(&json!({ "title": n.title, "body": n.body, "link": n.link })) {
            Ok(_) => shown += 1,
            Err(e) => (d.log)(&format!("notification not shown: {e}")),
        }
    }
    Ok(shown)
}

static STOP: std::sync::Mutex<Option<Arc<AtomicBool>>> = std::sync::Mutex::new(None);

/// Quitting: the checks stop before the database does.
pub fn stop_all() {
    if let Some(f) = STOP.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        f.store(true, Ordering::Relaxed);
    }
}

/// Checks once a minute until the returned flag is set (native_models.rs, on native PostgreSQL; on PGlite the
/// engine's alert-notifier.ts shows them instead, so each alert is shown once).
pub fn start(d: Deps, every: Duration) -> Arc<AtomicBool> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(every);
        let (mut alerts, mut tasks) = (crate::directory::merged::Backoff::default(), crate::directory::merged::Backoff::default());
        loop {
            tick.tick().await;
            // Quitting: the database is stopping, so a check can only fail.
            if flag.load(Ordering::Relaxed) || crate::postgres::stopping() {
                return;
            }
            match notify_new_alerts(&d).await {
                Ok(_) => alerts.ok(),
                Err(e) => {
                    if let Some(n) = alerts.failed() {
                        (d.log)(&format!("alert check failed{}: {}", if n > 1 { format!(" ({n} times in a row)") } else { String::new() }, e.message));
                    }
                }
            }
            match notify_task_reminders(&d).await {
                Ok(_) => tasks.ok(),
                Err(e) => {
                    if let Some(n) = tasks.failed() {
                        (d.log)(&format!("task reminder check failed{}: {}", if n > 1 { format!(" ({n} times in a row)") } else { String::new() }, e.message));
                    }
                }
            }
        }
    });
    *STOP.lock().unwrap_or_else(|e| e.into_inner()) = Some(stop.clone());
    stop
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::fake::{block_on, Fake};
    use std::collections::HashMap;
    use std::sync::Mutex;

    #[derive(Clone)]
    struct Alert {
        id: &'static str,
        level: &'static str,
        at: &'static str,
    }

    struct World {
        settings: Arc<Mutex<HashMap<String, String>>>,
        clock: Arc<Mutex<String>>,
        db: Arc<Fake>,
    }

    fn world(alerts: Vec<Alert>, mac_on: bool) -> World {
        let settings = Arc::new(Mutex::new(HashMap::new()));
        let clock = Arc::new(Mutex::new("2026-12-01T09:00:00Z".to_string()));
        let (s, c) = (settings.clone(), clock.clone());
        let db = Fake::new(move |sql, params, _| {
            if sql.starts_with("select now()") {
                return Ok(vec![json!({ "now": *c.lock().unwrap() })]);
            }
            if sql.contains("from climbos_local.settings") {
                let k = params[0].as_str().unwrap();
                return Ok(s.lock().unwrap().get(k).map(|v| vec![json!({ "value": v })]).unwrap_or_default());
            }
            if sql.contains("insert into climbos_local.settings") {
                s.lock().unwrap().insert(params[0].as_str().unwrap().into(), params[1].as_str().unwrap().into());
                return Ok(vec![]);
            }
            if sql.contains("from public.intel_alerts") {
                let (from, to) = (params[1].as_str().unwrap(), params[2].as_str().unwrap());
                return Ok(alerts
                    .iter()
                    .filter(|a| a.at > from && a.at <= to)
                    .map(|a| json!({ "id": a.id, "slug": "fixture-co", "type": "funding", "level": a.level, "title": format!("Fixture {} raised money", a.id), "body": "Seed round", "link": format!("/app/fixture-co/leads/companies/{}", a.id), "created_at": a.at }))
                    .collect());
            }
            if sql.contains("alert_channel_on") {
                return Ok(vec![json!({ "on": mac_on })]);
            }
            Err(format!("unexpected query: {sql}"))
        });
        World { settings, clock, db }
    }

    fn deps(w: &World, shown: Arc<Mutex<Vec<Value>>>, user: Option<&'static str>, shell: bool) -> Deps {
        let notify: Notify = Arc::new(move |p| {
            shown.lock().unwrap().push(p.clone());
            Ok(Value::Null)
        });
        Deps { db: w.db.clone(), notify: shell.then_some(notify), user_id: Arc::new(move || Box::pin(async move { user.map(str::to_string) })), log: Arc::new(|_| {}) }
    }

    #[test]
    fn start_from_now_then_show_high_and_above_each_once() {
        let w = world(vec![Alert { id: "a", level: "high", at: "2026-12-01T08:00:00Z" }, Alert { id: "b", level: "high", at: "2026-12-01T09:00:30Z" }, Alert { id: "c", level: "medium", at: "2026-12-01T09:00:40Z" }], true);
        let shown = Arc::new(Mutex::new(vec![]));
        let d = deps(&w, shown.clone(), Some("user-1"), true);
        assert_eq!(block_on(notify_new_alerts(&d)).unwrap(), 0);
        assert_eq!(w.settings.lock().unwrap()[CURSOR_KEY], "2026-12-01T09:00:00Z");
        *w.clock.lock().unwrap() = "2026-12-01T09:01:00Z".into();
        assert_eq!(block_on(notify_new_alerts(&d)).unwrap(), 1);
        assert_eq!(*shown.lock().unwrap(), vec![json!({ "title": "Fixture b raised money", "body": "Seed round", "link": "/app/fixture-co/leads/companies/b" })]);
        *w.clock.lock().unwrap() = "2026-12-01T09:02:00Z".into();
        assert_eq!(block_on(notify_new_alerts(&d)).unwrap(), 0);
        assert_eq!(shown.lock().unwrap().len(), 1);
    }

    #[test]
    fn many_at_once_become_one_that_opens_the_alerts_list() {
        let at = ["2026-12-01T09:00:11Z", "2026-12-01T09:00:12Z", "2026-12-01T09:00:13Z", "2026-12-01T09:00:14Z", "2026-12-01T09:00:15Z"];
        let ids = ["1", "2", "3", "4", "5"];
        let w = world(ids.iter().zip(at).map(|(id, at)| Alert { id, level: "very_high", at }).collect(), true);
        w.settings.lock().unwrap().insert(CURSOR_KEY.into(), "2026-12-01T08:59:00Z".into());
        *w.clock.lock().unwrap() = "2026-12-01T09:01:00Z".into();
        let shown = Arc::new(Mutex::new(vec![]));
        assert_eq!(block_on(notify_new_alerts(&deps(&w, shown.clone(), Some("user-1"), true))).unwrap(), 1);
        assert_eq!(shown.lock().unwrap()[0], json!({ "title": "5 new alerts", "body": "Fixture 1 raised money; Fixture 2 raised money and 3 more", "link": "/app/fixture-co/leads/signals?view=alerts" }));
    }

    #[test]
    fn nothing_when_switched_off_nobody_signed_in_or_no_notifications() {
        let rows = || vec![Alert { id: "a", level: "very_high", at: "2026-12-01T09:00:30Z" }];
        let off = world(rows(), false);
        off.settings.lock().unwrap().insert(CURSOR_KEY.into(), "2026-12-01T08:00:00Z".into());
        *off.clock.lock().unwrap() = "2026-12-01T09:01:00Z".into();
        let shown = Arc::new(Mutex::new(vec![]));
        assert_eq!(block_on(notify_new_alerts(&deps(&off, shown.clone(), Some("user-1"), true))).unwrap(), 0);
        assert_eq!(block_on(notify_new_alerts(&deps(&world(rows(), true), shown.clone(), None, true))).unwrap(), 0);
        assert_eq!(block_on(notify_new_alerts(&deps(&world(rows(), true), shown.clone(), Some("user-1"), false))).unwrap(), 0);
        assert!(shown.lock().unwrap().is_empty());
    }

    #[test]
    fn task_reminders_show_once_each_from_now_and_many_become_one() {
        let settings = Arc::new(Mutex::new(HashMap::new()));
        let clock = Arc::new(Mutex::new("2026-12-01T09:00:00Z".to_string()));
        let (st, c) = (settings.clone(), clock.clone());
        let reminders = [("Task due: Call Ana", "2026-12-01T08:00:00Z"), ("Task due: Send the deck", "2026-12-01T09:00:30Z")];
        let db = Fake::new(move |sql, params, _| {
            if sql.starts_with("select now()") {
                return Ok(vec![json!({ "now": *c.lock().unwrap() })]);
            }
            if sql.contains("from climbos_local.settings") {
                let k = params[0].as_str().unwrap();
                return Ok(st.lock().unwrap().get(k).map(|v| vec![json!({ "value": v })]).unwrap_or_default());
            }
            if sql.contains("insert into climbos_local.settings") {
                st.lock().unwrap().insert(params[0].as_str().unwrap().into(), params[1].as_str().unwrap().into());
                return Ok(vec![]);
            }
            if sql.contains("kind = 'task.due'") {
                assert_eq!(params[0], json!("user-1"));
                let (from, to) = (params[1].as_str().unwrap(), params[2].as_str().unwrap());
                return Ok(reminders.iter().filter(|(_, at)| *at > from && *at <= to).map(|(t, at)| json!({ "title": t, "body": "Ana Lee, Acme", "link": "/app/acme/tasks?task=1", "created_at": at })).collect());
            }
            Err(format!("unexpected query: {sql}"))
        });
        let w = World { settings: settings.clone(), clock: clock.clone(), db };
        let shown = Arc::new(Mutex::new(vec![]));
        let d = deps(&w, shown.clone(), Some("user-1"), true);
        // The first pass starts from now: what was there before is in the bell.
        assert_eq!(block_on(notify_task_reminders(&d)).unwrap(), 0);
        assert_eq!(settings.lock().unwrap()[TASK_CURSOR_KEY], "2026-12-01T09:00:00Z");
        *clock.lock().unwrap() = "2026-12-01T09:01:00Z".into();
        assert_eq!(block_on(notify_task_reminders(&d)).unwrap(), 1);
        assert_eq!(*shown.lock().unwrap(), vec![json!({ "title": "Task due: Send the deck", "body": "Ana Lee, Acme", "link": "/app/acme/tasks?task=1" })]);
        *clock.lock().unwrap() = "2026-12-01T09:02:00Z".into();
        assert_eq!(block_on(notify_task_reminders(&d)).unwrap(), 0);
        // Nobody signed in: nothing.
        assert_eq!(block_on(notify_task_reminders(&deps(&w, shown.clone(), None, true))).unwrap(), 0);

        let many: Vec<crate::query::Row> = (1..=5).map(|i| json!({ "title": format!("Task due: T{i}"), "link": "/app/acme/tasks?task=x" }).as_object().unwrap().clone()).collect();
        assert_eq!(
            task_notifications_for(&many, 3),
            vec![MacNotification { title: "5 tasks due".into(), body: "T1; T2 and 3 more".into(), link: "/app/acme/tasks".into() }]
        );
    }

    #[test]
    fn grouping_and_fallback_bodies_match_the_shared_rules() {
        let a = |slug: &str, kind: &str, body: Option<&str>| MacAlert { workspace_slug: slug.into(), kind: kind.into(), level: "high".into(), title: "T".into(), body: body.map(Into::into), link: "/app/x".into() };
        assert_eq!(mac_notifications_for(&[a("w", "tender", None)], 3)[0].body, "New tender match");
        assert_eq!(mac_notifications_for(&[a("w", "nope", None)], 3)[0].body, "New alert");
        let mixed: Vec<_> = (0..4).map(|i| a(if i % 2 == 0 { "w1" } else { "w2" }, "funding", Some("b"))).collect();
        assert_eq!(mac_notifications_for(&mixed, 3)[0].link, "/app");
        assert_eq!(cut(&"x".repeat(250), 200).chars().count(), 200);
    }
}
