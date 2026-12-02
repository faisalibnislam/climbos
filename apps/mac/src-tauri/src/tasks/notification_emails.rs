//! deliver_notification_emails (cron, every minute): emails each person the notifications they asked for by email in
//! Settings › Notifications. A port of apps/worker/src/tasks/notification-emails.ts.
//!
//! The claim marks every new notification as handled for email and returns only the wanted ones, so each is emailed at
//! most once. A failed send is logged, not retried. Off until RESEND_API_KEY, NOTIFICATIONS_FROM_EMAIL and APP_URL are
//! all set; then nothing is claimed, so turning it on later doesn't email old notifications.

use serde::Serialize;
use serde_json::{json, Value};

use super::db::text;
use super::http::HttpRequest;
use super::{TaskCtx, TaskFuture};

pub struct ClaimedEmail {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    pub email: String,
    pub name: Option<String>,
}

/// The first `n` UTF-16 units of `s`, as JavaScript's `slice(0, n)` (never splitting a character).
pub(crate) fn js_slice(s: &str, n: usize) -> String {
    let mut used = 0;
    let mut out = String::new();
    for c in s.chars() {
        used += c.len_utf16();
        if used > n {
            break;
        }
        out.push(c);
    }
    out
}

/// The `/app/<slug>` a link starts with (`/^\/app\/([a-z0-9-]+)(?:[/?#]|$)/`).
fn workspace_slug(link: &str) -> Option<&str> {
    let rest = link.strip_prefix("/app/")?;
    let end = rest.find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')).unwrap_or(rest.len());
    if end == 0 {
        return None;
    }
    match rest[end..].chars().next() {
        None | Some('/') | Some('?') | Some('#') => Some(&rest[..end]),
        _ => None,
    }
}

/// The message for one notification: plain text, a link into the app, and where to change what gets emailed.
pub fn notification_email(n: &ClaimedEmail, app_url: &str) -> (String, String) {
    let link = n.link.as_deref().unwrap_or("");
    let slug = workspace_slug(link);
    let open = if !link.is_empty() && link.starts_with('/') && !link.starts_with("//") { format!("{app_url}{link}") } else { format!("{app_url}/app") };
    let settings = match slug {
        Some(s) => format!("{app_url}/app/{s}/settings/notifications"),
        None => format!("{app_url}/app"),
    };
    let hello = match n.name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(name) => format!("Hi {},", name.split_whitespace().next().unwrap_or(name)),
        None => "Hi,".to_string(),
    };
    let mut lines = vec![hello, String::new(), n.title.clone()];
    if let Some(b) = n.body.as_deref().filter(|b| !b.is_empty()) {
        lines.push(String::new());
        lines.push(b.to_string());
    }
    lines.extend([
        String::new(),
        format!("Open it: {open}"),
        String::new(),
        "—".to_string(),
        format!("You get this because it's on in your notification settings. Change what we email you: {settings}"),
    ]);
    (js_slice(&n.title, 150), lines.join("\n"))
}

/// Resend's request body, keys in the TypeScript's order.
#[derive(Serialize)]
pub(crate) struct ResendText<'a> {
    pub from: &'a str,
    pub to: [&'a str; 1],
    pub subject: &'a str,
    pub text: &'a str,
}

/// `env.APP_URL?.trim().replace(/\/+$/, "") || undefined`
pub(crate) fn app_url(ctx: &TaskCtx) -> Option<String> {
    ctx.env.get("APP_URL").map(|u| u.trim_end_matches('/').to_string()).filter(|u| !u.is_empty())
}

pub fn deliver_notification_emails(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let (Some(key), Some(from), Some(app)) = (ctx.env.get("RESEND_API_KEY"), ctx.env.get("NOTIFICATIONS_FROM_EMAIL"), app_url(&ctx)) else { return Ok(()) };
        let rows = ctx.db.service_rows("select id, user_id, kind, title, body, link, email, name from public.claim_notification_deliveries('email', $1)", &[json!(50)]).await?;
        let (mut sent, mut failed) = (0, 0);
        for r in &rows {
            if ctx.stopping() {
                break;
            }
            let n = ClaimedEmail {
                id: text(r, "id").unwrap_or_default(),
                kind: text(r, "kind").unwrap_or_default(),
                title: text(r, "title").unwrap_or_default(),
                body: text(r, "body"),
                link: text(r, "link"),
                email: text(r, "email").unwrap_or_default(),
                name: text(r, "name"),
            };
            if n.email.is_empty() {
                continue;
            }
            let (subject, body) = notification_email(&n, &app);
            let payload = serde_json::to_vec(&ResendText { from: &from, to: [&n.email], subject: &subject, text: &body }).unwrap_or_default();
            let req = HttpRequest {
                method: "POST".into(),
                url: "https://api.resend.com/emails".into(),
                headers: vec![
                    ("Authorization".into(), format!("Bearer {key}")),
                    ("Content-Type".into(), "application/json".into()),
                    ("Idempotency-Key".into(), format!("notification-{}", n.id)),
                ],
                body: payload,
                timeout_ms: 15_000,
                ..Default::default()
            };
            match ctx.http.send(req).await {
                Ok(res) if res.ok() => sent += 1,
                Ok(res) => {
                    failed += 1;
                    ctx.log.warn("notification email failed", Some(json!({ "status": res.status, "kind": n.kind })));
                }
                Err(_) => {
                    failed += 1;
                    ctx.log.warn("notification email failed", Some(json!({ "kind": n.kind })));
                }
            }
        }
        if sent > 0 || failed > 0 {
            ctx.log.info("notification emails", Some(json!({ "sent": sent, "failed": failed })));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::testkit::{workspace, Kit};
    use super::*;

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/notification-emails.json")).unwrap();
        for c in f["notificationEmail"].as_array().unwrap() {
            let i = &c["in"];
            let n = ClaimedEmail {
                id: "x".into(),
                kind: "k".into(),
                title: i["title"].as_str().unwrap().into(),
                body: i["body"].as_str().map(String::from),
                link: i["link"].as_str().map(String::from),
                email: "a@b.test".into(),
                name: i["name"].as_str().map(String::from),
            };
            let (subject, text) = notification_email(&n, i["appUrl"].as_str().unwrap());
            assert_eq!(json!({ "subject": subject, "text": text }), c["out"], "{i}");
        }
    }

    #[test]
    fn emails_claimed_notifications_through_resend_once() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let (ws, uid) = workspace(&kit, "notes").await;
            let http = FakeHttp::status(200);
            // Off without the three settings: nothing claimed, nothing sent.
            let (ctx, _) = kit.ctx("deliver_notification_emails", http.clone(), &[("RESEND_API_KEY", "re_test")]);
            deliver_notification_emails(ctx, Value::Null).await.unwrap();
            assert!(http.requests().is_empty());

            kit.owner(
                "insert into public.user_settings (user_id, notification_prefs) values ($1::uuid, '{\"jobs\": {\"email\": true}}'::jsonb)
                 on conflict (user_id) do update set notification_prefs = excluded.notification_prefs",
                &[json!(uid)],
            )
            .await;
            kit.owner(
                "insert into public.notifications (workspace_id, user_id, kind, title, body, link) values ($1::uuid, $2::uuid, 'job.done', 'Import finished', '120 people added.', '/app/notes/contacts')",
                &[json!(ws), json!(uid)],
            )
            .await;
            let env = [("RESEND_API_KEY", "re_test"), ("NOTIFICATIONS_FROM_EMAIL", "climbOS <n@example.test>"), ("APP_URL", "https://app.example.test/")];
            let (ctx, log) = kit.ctx("deliver_notification_emails", http.clone(), &env);
            deliver_notification_emails(ctx, Value::Null).await.unwrap();
            let sent = http.requests();
            assert_eq!(sent.len(), 1, "{:?}", log.lock().unwrap());
            let r = &sent[0];
            assert_eq!(r.url, "https://api.resend.com/emails");
            assert_eq!(r.pinned, None);
            assert!(r.headers.contains(&("Authorization".into(), "Bearer re_test".into())));
            let body = String::from_utf8(r.body.clone()).unwrap();
            assert!(body.starts_with(r#"{"from":"climbOS <n@example.test>","to":["notes@example.test"],"subject":"Import finished","text":"Hi,\n\nImport finished\n\n120 people added.\n\nOpen it: https://app.example.test/app/notes/contacts"#), "{body}");
            assert_eq!(log.lock().unwrap().last().unwrap(), r#"info deliver_notification_emails: notification emails {"failed":0,"sent":1}"#);
            // Claimed once: a second run sends nothing.
            let (ctx, _) = kit.ctx("deliver_notification_emails", http.clone(), &env);
            deliver_notification_emails(ctx, Value::Null).await.unwrap();
            assert_eq!(http.requests().len(), 1);
        });
    }
}
