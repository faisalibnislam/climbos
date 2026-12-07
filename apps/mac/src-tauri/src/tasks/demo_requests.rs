//! Demo requests (docs/gaps-2026-12.md G38, owner decision 2026-12-07): climbos.app's "Request a demo" posts to the
//! team's relay (apps/relay/src/demo.ts); this pulls them into `public.demo_requests` and Admin › Demo requests
//! approves or declines them.
//!
//! - `demo_requests_pull` (every 5 minutes, on the Mac holding the sending lease, like the relay's unsubscribes): a
//!   batch from the relay, each request stored (a repeat from the same email updates the open one), the team's Owners
//!   and Admins told in the bell, then the batch acknowledged so the relay forgets it. Team sync carries the rows and
//!   the notifications to the other Macs. "Check now" on the page runs the same pull on this Mac.
//! - [`list`] and [`record_decision`] back the page (account/team_api.rs, which also invites through the sign-in
//!   service before an approval is recorded).
//!
//! Requests keep the relay's id, so two Macs that pull the same batch write the same row.

use serde_json::{json, Value};

use super::db::{text, Db};
use super::http::{Http, HttpRequest};
use super::{TaskCtx, TaskError, TaskFuture};

/// Where the team's relay is and how to sign in to it.
#[derive(Debug, Clone)]
pub struct RelayTarget {
    pub team_id: String,
    pub team_key: String,
    pub relay_url: String,
}

/// What one pull did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PullOutcome {
    /// `stored` requests written (new or updated), `new` of them new, `skipped` malformed ones dropped.
    Pulled { stored: usize, new: usize, skipped: usize },
    /// The relay sends demo requests to another team (or to none yet: `configured` false).
    OtherTeam { tag: String, configured: bool },
    /// The relay doesn't know this team yet (it hasn't synced through it).
    NoTeamYet,
}

/// The bell notification's link for a request (also how it's found again to mark it read).
pub fn link_for(id: &str) -> String {
    format!("/admin/demo-requests?id={id}")
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

fn is_email(s: &str) -> bool {
    let Some((local, domain)) = s.split_once('@') else { return false };
    !local.is_empty() && domain.contains('.') && !domain.starts_with('.') && !domain.ends_with('.') && !s.chars().any(char::is_whitespace) && !domain.contains('@') && s.chars().count() <= 254
}

/// One request as the relay sends it, checked against the table's rules; None when it can't be stored.
#[derive(Debug, Clone, PartialEq)]
pub struct Incoming {
    pub id: String,
    pub name: String,
    pub email: String,
    pub company: Option<String>,
    pub website: Option<String>,
    pub message: Option<String>,
    pub created_ms: f64,
    pub updated_ms: f64,
}

fn field(v: &Value, k: &str, max: usize) -> Result<Option<String>, ()> {
    match v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(s) if s.chars().count() <= max => Ok(Some(s.to_string())),
        Some(_) => Err(()),
    }
}

pub fn parse_item(v: &Value) -> Option<Incoming> {
    let id = v.get("id").and_then(Value::as_str).map(str::to_lowercase).filter(|i| is_uuid(i))?;
    let email = v.get("email").and_then(Value::as_str).map(|e| e.trim().to_lowercase()).filter(|e| is_email(e))?;
    let name = field(v, "name", 120).ok()??;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let ms = |k: &str| v.get(k).and_then(Value::as_f64).filter(|t| *t > 0.0 && *t <= now + 86_400_000.0);
    let updated_ms = ms("updatedAt").unwrap_or(now);
    Some(Incoming {
        id,
        name,
        email,
        company: field(v, "company", 160).ok()?,
        website: field(v, "website", 300).ok()?,
        message: field(v, "message", 2000).ok()?,
        created_ms: ms("createdAt").unwrap_or(updated_ms),
        updated_ms,
    })
}

/// The bell's words for a new request.
fn notice(r: &Incoming) -> (String, String) {
    let name: String = r.name.chars().take(120).collect();
    let body = match &r.company {
        Some(c) => format!("{c} · {}. Approve or decline it in Admin › Demo requests.", r.email),
        None => format!("{}. Approve or decline it in Admin › Demo requests.", r.email),
    };
    (format!("Demo request from {name}"), body)
}

/// Stores one request: updates the open request from the same email (asking again), else writes it under the relay's
/// id; a request that was already approved or declined stays as it was. Returns Some(true) when it's new.
pub async fn store_one(db: &Db, r: &Incoming) -> Result<Option<bool>, TaskError> {
    let mut q = db.as_service().await?;
    let again = json!([{ "at": iso(r.updated_ms), "what": "asked_again" }]);
    let merged = q
        .query(
            "update public.demo_requests set name = $2, company = $3, website = $4, message = $5,
               updated_at = to_timestamp($6::double precision / 1000), history = history || $7::jsonb
             where email = $1 and status = 'new' and updated_at < to_timestamp($6::double precision / 1000)
             returning id::text",
            &[json!(r.email), json!(r.name), json!(r.company), json!(r.website), json!(r.message), json!(r.updated_ms), json!(again.to_string())],
        )
        .await?;
    if !merged.is_empty() {
        q.commit().await?;
        return Ok(Some(false));
    }
    // Same email, open, and not older: the newer copy is already here (another Mac pulled it first).
    if q.row("select 1 as x from public.demo_requests where email = $1 and status = 'new'", &[json!(r.email)]).await?.is_some() {
        q.commit().await?;
        return Ok(None);
    }
    let asked = json!([{ "at": iso(r.created_ms), "what": "asked" }]);
    let row = q
        .row(
            "insert into public.demo_requests (id, name, email, company, website, message, created_at, updated_at, history)
             values ($1::uuid, $2, $3, $4, $5, $6, to_timestamp($7::double precision / 1000), to_timestamp($8::double precision / 1000), $9::jsonb)
             on conflict (id) do nothing
             returning id::text",
            &[json!(r.id), json!(r.name), json!(r.email), json!(r.company), json!(r.website), json!(r.message), json!(r.created_ms), json!(r.updated_ms), json!(asked.to_string())],
        )
        .await?;
    if row.is_none() {
        q.commit().await?;
        return Ok(None);
    }
    let (title, body) = notice(r);
    // Every Owner and Admin, in every workspace's bell (handling the request marks them all read).
    q.query(
        "insert into public.notifications (workspace_id, user_id, kind, title, body, link)
         select w.id, t.user_id, 'demo.request', $1, $2, $3
           from public.team_members t cross join public.workspaces w
          where t.role in ('owner', 'admin')",
        &[json!(title), json!(body), json!(link_for(&r.id))],
    )
    .await?;
    q.commit().await?;
    Ok(Some(true))
}

fn iso(ms: f64) -> String {
    let secs = (ms / 1000.0).floor() as i64;
    chrono::DateTime::<chrono::Utc>::from_timestamp(secs, ((ms - secs as f64 * 1000.0) * 1_000_000.0) as u32).map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_default()
}

/// POST /v1/teams/<tag>/<action> with the team's token: (status, body).
async fn relay_call(http: &dyn Http, t: &RelayTarget, action: &str, body: Value) -> Result<(u16, Value), String> {
    let token = crate::sync::crypto::relay_token(&t.team_id, &t.team_key)?;
    let url = format!("{}/v1/teams/{}/{action}", t.relay_url.trim_end_matches('/'), crate::sync::crypto::team_tag(&t.team_id));
    let req = HttpRequest {
        method: "POST".into(),
        url,
        headers: vec![("authorization".into(), format!("Bearer {token}")), ("content-type".into(), "application/json".into())],
        body: body.to_string().into_bytes(),
        timeout_ms: 20_000,
        ..Default::default()
    };
    let res = http.send(req).await.map_err(|e| e.message)?;
    let status = res.status;
    Ok((status, res.json().unwrap_or(Value::Null)))
}

/// Pulls up to `max_batches` batches from the relay, stores them and acknowledges each batch.
pub async fn pull(http: &dyn Http, db: &Db, t: &RelayTarget, max_batches: usize) -> Result<PullOutcome, String> {
    let (mut stored, mut new, mut skipped) = (0, 0, 0);
    for _ in 0..max_batches {
        let (status, page) = relay_call(http, t, "demo_requests", json!({ "limit": 200 })).await?;
        if status == 403 && page.get("intake").and_then(Value::as_bool) == Some(false) {
            return Ok(PullOutcome::OtherTeam { tag: crate::sync::crypto::team_tag(&t.team_id), configured: page.get("configured").and_then(Value::as_bool).unwrap_or(false) });
        }
        if status == 404 {
            return Ok(PullOutcome::NoTeamYet);
        }
        if !(200..300).contains(&status) {
            return Err(format!("climbOS cloud answered {status}"));
        }
        let items = page.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        if items.is_empty() {
            break;
        }
        for it in &items {
            let Some(r) = parse_item(it) else {
                skipped += 1;
                continue;
            };
            match store_one(db, &r).await {
                Ok(Some(is_new)) => {
                    stored += 1;
                    new += usize::from(is_new);
                }
                Ok(None) => {}
                Err(e) => {
                    // Not acknowledged: the relay keeps it for the next pull.
                    return Err(format!("couldn't store a demo request: {}", e.0));
                }
            }
        }
        let up_to = items.iter().filter_map(|i| i.get("seq").and_then(Value::as_i64)).max().unwrap_or(0);
        let (s, _) = relay_call(http, t, "demo_requests_ack", json!({ "upTo": up_to })).await?;
        if !(200..300).contains(&s) {
            return Err(format!("climbOS cloud answered {s}"));
        }
        if page.get("more").and_then(Value::as_bool) != Some(true) {
            break;
        }
    }
    Ok(PullOutcome::Pulled { stored, new, skipped })
}

pub fn demo_requests_pull(ctx: TaskCtx, _payload: Value) -> TaskFuture {
    Box::pin(async move {
        let Some(rt) = crate::runtime::get() else { return Ok(()) };
        let Some(team) = rt.team() else { return Ok(()) };
        let t = RelayTarget { team_id: team.team_id, team_key: team.team_key, relay_url: rt.relay_url() };
        match pull(&*ctx.http, &ctx.db, &t, 10).await.map_err(TaskError)? {
            PullOutcome::Pulled { stored, new, skipped } if stored > 0 || skipped > 0 => {
                ctx.log.info("demo requests from the relay", Some(json!({ "stored": stored, "new": new, "skipped": skipped })));
            }
            _ => {}
        }
        Ok(())
    })
}

// ------------------------------------------------------------------------------------------------ the page

/// Every request, open ones first, then the newest (at most 500). As the app's own role: it reads auth.users, which
/// service_role can't.
pub async fn list(db: &Db) -> Result<Vec<Value>, TaskError> {
    Ok(db
        .runner_rows(
            "select r.id::text, r.name, r.email, r.company, r.website, r.message, r.status,
                    r.created_at::text, r.updated_at::text, r.handled_at::text, r.handled_by_email, r.invited_role, r.history,
                    exists (select 1 from public.team_members t join auth.users u on u.id = t.user_id where lower(u.email) = r.email) as on_team
               from public.demo_requests r
              order by (r.status = 'new') desc, r.updated_at desc
              limit 500",
            &[],
        )
        .await?)
}

/// One request's email and status, or None.
pub async fn find(db: &Db, id: &str) -> Result<Option<(String, String)>, TaskError> {
    if !is_uuid(id) {
        return Ok(None);
    }
    let row = db.service_row("select email, status from public.demo_requests where id = $1::uuid", &[json!(id)]).await?;
    Ok(row.map(|r| (text(&r, "email").unwrap_or_default(), text(&r, "status").unwrap_or_default())))
}

/// Records an approval (after the invite went through) or a decline: status, who, when, the history line, the audit
/// log, and the bell's notifications for it marked read. False when someone else handled it first.
pub async fn record_decision(db: &Db, id: &str, approve: bool, role: Option<&str>, by_email: &str) -> Result<bool, TaskError> {
    // Who, from auth.users (the app's own role reads it; service_role can't).
    let actor = db.runner_rows("select id::text from auth.users where lower(email) = lower($1)", &[json!(by_email)]).await?.into_iter().next().and_then(|r| text(&r, "id"));
    let mut q = db.as_service().await?;
    let now = q.row("select now()::text as now", &[]).await?.and_then(|r| text(&r, "now")).unwrap_or_default();
    let mut entry = json!({ "at": now, "what": if approve { "approved" } else { "declined" }, "by": by_email });
    if let (true, Some(role)) = (approve, role) {
        entry["role"] = json!(role);
    }
    let done = q
        .row(
            "update public.demo_requests set status = $2, handled_at = now(), updated_at = now(), handled_by = $3::uuid, handled_by_email = $4,
               invited_role = $5, history = history || $6::jsonb
             where id = $1::uuid and status = 'new'
             returning email, company",
            &[json!(id), json!(if approve { "approved" } else { "declined" }), json!(actor), json!(by_email), json!(if approve { role } else { None }), json!(json!([entry]).to_string())],
        )
        .await?;
    let Some(done) = done else {
        q.commit().await?;
        return Ok(false);
    };
    q.query(
        "insert into public.audit_log (workspace_id, actor_id, action, target_type, target_id, details, platform)
         values (null, $1::uuid, $2, 'demo_request', $3, $4::jsonb, true)",
        &[
            json!(actor),
            json!(if approve { "admin.demo_approved" } else { "admin.demo_declined" }),
            json!(id),
            json!(json!({ "email": done["email"], "company": done["company"], "role": if approve { role } else { None } }).to_string()),
        ],
    )
    .await?;
    q.query("update public.notifications set read_at = now() where kind = 'demo.request' and link = $1 and read_at is null", &[json!(link_for(id))]).await?;
    q.commit().await?;
    Ok(true)
}

/// Opening the page: this person's demo-request notifications are read.
pub async fn mark_seen(db: &Db, user_email: &str) -> Result<(), TaskError> {
    db.runner_rows(
        "update public.notifications n set read_at = now() from auth.users u
          where n.kind = 'demo.request' and n.read_at is null and n.user_id = u.id and lower(u.email) = lower($1)",
        &[json!(user_email)],
    )
    .await?;
    Ok(())
}

#[cfg(test)]
#[path = "demo_requests_tests.rs"]
mod tests;
