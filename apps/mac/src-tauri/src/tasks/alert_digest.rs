//! alert_digest (hourly): each person whose digest hour it is gets one email a day with the alerts since their last
//! digest, through the same sender as notification emails (Resend, NOTIFICATIONS_FROM_EMAIL, APP_URL). Nothing is
//! sent when there is nothing new. The day's slot is claimed before sending, so it goes out once. A port of
//! apps/worker/src/tasks/alerts.ts `makeAlertDigest` and @climbos/leads/intel `digestEmail`.

use serde_json::{json, Value};

use super::db::text;
use super::http::HttpRequest;
use super::notification_emails::{app_url, js_slice, ResendText};
use super::{TaskCtx, TaskFuture};

#[derive(Debug, Clone)]
pub struct DigestItem {
    pub workspace_slug: String,
    pub workspace_name: String,
    pub kind: String,
    pub level: String,
    pub title: String,
    pub body: Option<String>,
    pub link: String,
}

fn type_label(t: &str) -> Option<&'static str> {
    Some(match t {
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

fn level_label(l: &str) -> Option<&'static str> {
    Some(match l {
        "low" => "Low",
        "medium" => "Medium",
        "high" => "High",
        "very_high" => "Very High",
        _ => return None,
    })
}

/// `s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s`
fn cut(s: &str, n: usize) -> String {
    if s.encode_utf16().count() > n {
        format!("{}…", js_slice(s, n - 1).trim_end())
    } else {
        s.to_string()
    }
}

/// The digest's subject and text, or None when there is nothing in it.
pub fn digest_email(items: &[DigestItem], name: Option<&str>, app_url: &str) -> Option<(String, String)> {
    let top = items.first()?;
    let hello = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => format!("Hi {},", n.split_whitespace().next().unwrap_or(n)),
        None => "Hi,".into(),
    };
    let mut spaces: Vec<(&str, Vec<&DigestItem>)> = Vec::new();
    for i in items {
        match spaces.iter_mut().find(|(s, _)| *s == i.workspace_slug) {
            Some((_, list)) => list.push(i),
            None => spaces.push((&i.workspace_slug, vec![i])),
        }
    }
    let mut lines = vec![hello, String::new(), format!("{} since your last digest.", if items.len() == 1 { "1 new alert".to_string() } else { format!("{} new alerts", items.len()) })];
    for (_, list) in &spaces {
        lines.push(String::new());
        lines.push(list[0].workspace_name.clone());
        for i in list {
            let level = level_label(&i.level).map(String::from).unwrap_or_else(|| i.level.clone());
            let kind = type_label(&i.kind).map(String::from).unwrap_or_else(|| i.kind.clone());
            lines.push(format!("- {} ({kind}, {level})", i.title));
            if let Some(b) = i.body.as_deref().filter(|b| !b.is_empty()) {
                lines.push(format!("  {b}"));
            }
            if i.link.starts_with('/') && !i.link.starts_with("//") {
                lines.push(format!("  {app_url}{}", i.link));
            }
        }
    }
    lines.push(String::new());
    lines.push("—".into());
    lines.push(format!("You get this once a day because the alert digest is on. Turn it off or mute alerts: {app_url}/app/{}/settings/notifications", top.workspace_slug));
    let subject = if items.len() == 1 { top.title.clone() } else { format!("{} new alerts: {}", items.len(), top.title) };
    Some((cut(&subject, 150), lines.join("\n")))
}

pub fn alert_digest(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let (Some(key), Some(from), Some(app)) = (ctx.env.get("RESEND_API_KEY"), ctx.env.get("NOTIFICATIONS_FROM_EMAIL"), app_url(&ctx)) else { return Ok(()) };
        let mut tx = ctx.db.as_service().await?;
        let now = tx.row("select now()::text as now", &[]).await?.and_then(|r| text(&r, "now")).unwrap_or_default();
        let due = tx.query("select user_id, email, name, day::text, since::text from public.alert_digest_due($1)", &[json!(now)]).await?;
        tx.commit().await?;
        let (mut sent, mut empty) = (0, 0);
        for d in &due {
            if ctx.stopping() {
                break;
            }
            let (user, day, since) = (text(d, "user_id").unwrap_or_default(), text(d, "day").unwrap_or_default(), text(d, "since").unwrap_or_default());
            let mut tx = ctx.db.as_service().await?;
            let claimed = tx.row("select public.claim_alert_digest($1, $2, $3, $4) as ok", &[json!(user), json!(day), json!(since), json!(now)]).await?.and_then(|r| r.get("ok").and_then(Value::as_bool)).unwrap_or(false);
            let items = if claimed {
                Some(tx.query("select workspace_slug, workspace_name, type, level, title, body, link, created_at::text from public.alert_digest_items($1, $2, $3)", &[json!(user), json!(since), json!(now)]).await?)
            } else {
                None
            };
            tx.commit().await?;
            let Some(items) = items else { continue };
            let items: Vec<DigestItem> = items
                .iter()
                .map(|r| DigestItem {
                    workspace_slug: text(r, "workspace_slug").unwrap_or_default(),
                    workspace_name: text(r, "workspace_name").unwrap_or_default(),
                    kind: text(r, "type").unwrap_or_default(),
                    level: text(r, "level").unwrap_or_default(),
                    title: text(r, "title").unwrap_or_default(),
                    body: text(r, "body"),
                    link: text(r, "link").unwrap_or_default(),
                })
                .collect();
            let Some((subject, body)) = digest_email(&items, text(d, "name").as_deref(), &app) else {
                empty += 1;
                ctx.db.service_rows("update public.alert_digests set alert_count = 0 where user_id = $1 and day = $2", &[json!(user), json!(day)]).await?;
                continue;
            };
            let email = text(d, "email").unwrap_or_default();
            let req = HttpRequest {
                method: "POST".into(),
                url: "https://api.resend.com/emails".into(),
                headers: vec![
                    ("Authorization".into(), format!("Bearer {key}")),
                    ("Content-Type".into(), "application/json".into()),
                    ("Idempotency-Key".into(), format!("alert-digest-{user}-{day}")),
                ],
                body: serde_json::to_vec(&ResendText { from: &from, to: [&email], subject: &subject, text: &body }).unwrap_or_default(),
                timeout_ms: 15_000,
                ..Default::default()
            };
            match ctx.http.send(req).await {
                Ok(res) if res.ok() => {
                    sent += 1;
                    ctx.db.service_rows("update public.alert_digests set alert_count = $3, sent_at = now() where user_id = $1 and day = $2", &[json!(user), json!(day), json!(items.len())]).await?;
                }
                Ok(res) => ctx.log.warn("alert digest failed", Some(json!({ "status": res.status }))),
                Err(_) => ctx.log.warn("alert digest failed", Some(json!({}))),
            }
        }
        if sent > 0 || empty > 0 {
            ctx.log.info("alert digests", Some(json!({ "sent": sent, "empty": empty })));
        }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::super::http::fake::FakeHttp;
    use super::super::testkit::Kit;
    use super::*;

    #[test]
    fn parity_fixture() {
        let f: Value = serde_json::from_str(include_str!("fixtures/alert-digest.json")).unwrap();
        for c in f["digestEmail"].as_array().unwrap() {
            let i = &c["in"];
            let items: Vec<DigestItem> = i["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| DigestItem {
                    workspace_slug: r["workspace_slug"].as_str().unwrap().into(),
                    workspace_name: r["workspace_name"].as_str().unwrap().into(),
                    kind: r["type"].as_str().unwrap().into(),
                    level: r["level"].as_str().unwrap().into(),
                    title: r["title"].as_str().unwrap().into(),
                    body: r["body"].as_str().map(String::from),
                    link: r["link"].as_str().unwrap().into(),
                })
                .collect();
            let got = digest_email(&items, i["name"].as_str(), i["appUrl"].as_str().unwrap()).map(|(s, t)| json!({ "subject": s, "text": t })).unwrap_or(Value::Null);
            assert_eq!(got, c["out"], "digestEmail {i}");
        }
    }

    #[test]
    fn off_without_the_sender_and_quiet_with_nothing_due() {
        let Some(kit) = Kit::start() else { return };
        tauri::async_runtime::block_on(async {
            let http = FakeHttp::status(200);
            let (ctx, log) = kit.ctx("alert_digest", http.clone(), &[]);
            alert_digest(ctx, Value::Null).await.unwrap();
            let env = [("RESEND_API_KEY", "re_test"), ("NOTIFICATIONS_FROM_EMAIL", "n@example.test"), ("APP_URL", "https://app.example.test")];
            let (ctx2, _) = kit.ctx("alert_digest", http.clone(), &env);
            alert_digest(ctx2, Value::Null).await.unwrap();
            assert!(http.requests().is_empty());
            assert!(log.lock().unwrap().is_empty());
        });
    }
}
